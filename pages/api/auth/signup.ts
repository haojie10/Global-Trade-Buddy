import { NextApiRequest, NextApiResponse } from 'next';
import bcrypt from 'bcryptjs';
import pool from '../../../lib/db';
import { setSessionCookie } from '../../../lib/auth';
import { checkRateLimit } from '../../../lib/rate-limit';
import { CREDIT_RULES } from '../../../lib/credit-rules';

/**
 * 校验密码强度：至少 8 位，包含字母和数字
 */
function validatePassword(password: string): string | null {
  if (password.length < 8) {
    return '密码长度至少 8 位';
  }
  if (!/[a-zA-Z]/.test(password)) {
    return '密码必须包含至少一个字母';
  }
  if (!/[0-9]/.test(password)) {
    return '密码必须包含至少一个数字';
  }
  return null;
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  // IP 级限流：1 分钟最多 5 次注册尝试
  if (checkRateLimit(req, res, { windowMs: 60 * 1000, max: 5 })) return;

  const { nickname, email, password, code } = req.body;
  if (!email || !password || !nickname) {
    return res.status(400).json({ error: '请填入完整的注册信息（含昵称）' });
  }

  // 昵称字节长度校验：使用 UTF-8 真实字节数（兼容 emoji）
  const nicknameByteLen = Buffer.byteLength(nickname, 'utf8');
  if (nicknameByteLen > 10) {
    return res.status(400).json({ error: '昵称不能超过 10 个字节 (5 个汉字)' });
  }

  // 昵称特殊字符校验：只允许中文、英文、数字
  if (!/^[a-zA-Z0-9\u4e00-\u9fa5]+$/.test(nickname)) {
    return res.status(400).json({ error: '昵称只能包含中文、英文和数字，不能带特殊符号' });
  }

  // 密码强度校验
  const passwordError = validatePassword(password);
  if (passwordError) {
    return res.status(400).json({ error: passwordError });
  }

  let dbClient: any = null;

  try {
    dbClient = await pool.connect();

    // 邮箱验证码核验
    if (email) {
      if (!code) {
        return res.status(400).json({ error: '请输入邮箱验证码' });
      }

      const cleanEmail = email.trim();
      const cleanCode = code.trim();

      const verifyRes = await dbClient.query(
        `SELECT id, code, expired_at
         FROM email_verifications
         WHERE LOWER(email) = LOWER($1)
         ORDER BY created_at DESC
         LIMIT 1`,
        [cleanEmail]
      );

      if (verifyRes.rows.length === 0) {
        return res.status(400).json({ error: '请先获取验证码' });
      }

      const verification = verifyRes.rows[0];

      if (verification.code !== cleanCode) {
        return res.status(400).json({ error: '验证码错误，请重新核对' });
      }

      const now = new Date();
      const expiredAt = new Date(verification.expired_at);
      if (isNaN(expiredAt.getTime()) || now > expiredAt) {
        return res.status(400).json({ error: '验证码已过期，请重新获取' });
      }

      // 核销已使用的验证码，防止在有效期内被重放
      await dbClient.query(
        'DELETE FROM email_verifications WHERE id = $1',
        [verification.id]
      );
    }
    // NOTE: 角色强制为 'user'，管理员只能通过数据库手动分配，防止注册自封管理员
    const selectedRole = 'user';
    const initialCredits = CREDIT_RULES.SIGNUP_BONUS; // 新用户注册即送 500 Credits
    const defaultMemberType = 'free';
    const defaultStatus = 'active';

    // 对密码进行 bcrypt 哈希处理（cost factor = 10）
    const passwordHash = await bcrypt.hash(password, 10);

    await dbClient.query('BEGIN');
    const signupRes = await dbClient.query(
      `INSERT INTO users (email, password, role, free_quota, download_quota, permanent_credits, subscription_credits, nickname, member_type, status) 
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) 
       RETURNING id, email, role, free_quota, download_quota, permanent_credits, subscription_credits, nickname, member_type, status`,
      [email, passwordHash, selectedRole, 0, 0, initialCredits, 0, nickname, defaultMemberType, defaultStatus]
    );

    const user = signupRes.rows[0];

    await dbClient.query(
      `INSERT INTO credit_transactions (user_id, delta, balance_after, tx_type, ref_id, description)
       VALUES ($1, $2, $3, 'signup_bonus', $4, '新用户注册赠送 Credits')`,
      [user.id, initialCredits, initialCredits, user.id]
    );
    await dbClient.query('COMMIT');

    // 注册成功后自动登录，设置 httpOnly Cookie
    setSessionCookie(res, { userId: user.id, role: user.role });

    const totalCredits = Number(user.permanent_credits || 0) + Number(user.subscription_credits || 0);

    return res.status(200).json({
      success: true,
      user: {
        id: user.id,
        email: user.email,
        role: user.role,
        credits: totalCredits,
        permanentCredits: Number(user.permanent_credits || 0),
        subscriptionCredits: Number(user.subscription_credits || 0),
        freeQuota: totalCredits,
        downloadQuota: user.download_quota,
        nickname: user.nickname,
        memberType: user.member_type,
        status: user.status
      },
    });
  } catch (err: any) {
    if (dbClient) {
      await dbClient.query('ROLLBACK').catch(() => {});
    }
    console.error('[SIGNUP ERROR] 用户注册发生异常:', err);
    if (err.code === '23505') {
      return res.status(400).json({ error: '该邮箱已被注册' });
    }
    const errorMsg = err.detail || err.message || '注册服务异常，请重试';
    return res.status(500).json({ error: errorMsg, code: err.code });
  } finally {
    if (dbClient) {
      dbClient.release();
    }
  }
}


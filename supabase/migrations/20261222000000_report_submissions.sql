CREATE TABLE IF NOT EXISTS report_submissions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title VARCHAR(255) NOT NULL,
  summary TEXT,
  category VARCHAR(50) NOT NULL DEFAULT 'customer',
  company_name VARCHAR(255),
  content_html TEXT NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  submitter VARCHAR(100),
  status VARCHAR(20) NOT NULL DEFAULT 'pending',
  review_note TEXT,
  reviewed_at TIMESTAMP WITH TIME ZONE,
  report_id UUID REFERENCES reports(id) ON DELETE SET NULL,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_report_submissions_status_created
  ON report_submissions(status, created_at DESC);

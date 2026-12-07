import PDFDocument from 'pdfkit';
import type {
  Cohort,
  PerformanceSnapshot,
  User,
  AtRiskAlert,
} from '../../shared/types';
import type { AnalyticsRange } from '../analytics/service';
import { datePart } from '../utils/timestamps';

type PDFDoc = PDFKit.PDFDocument;

/**
 * Phase 6 — PDF generators.
 *
 * pdfkit doesn't read CSS variables; colors are hardcoded as rgb() near the
 * existing --primary / --accent values used in client/src/styles/global.css.
 * If the brand palette changes, update these constants too.
 */

const COLORS = {
  text: '#1f2937',
  muted: '#6b7280',
  primary: '#3b82f6',
  accent: '#22c55e',
  warn: '#f59e0b',
  danger: '#ef4444',
  rule: '#e5e7eb',
};

function rangeLabel(range: AnalyticsRange): string {
  if (range.kind === 'days') return `Last ${range.days} days`;
  return `${range.from} → ${range.to}`;
}

function fmtPct(n: number | null): string {
  if (n === null || Number.isNaN(n)) return '—';
  return `${(n * 100).toFixed(1)}%`;
}

function fmtNum(n: number | null): string {
  if (n === null || Number.isNaN(n)) return '—';
  return n.toFixed(2);
}

async function renderToBuffer(
  render: (doc: PDFDoc) => void
): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    const doc = new PDFDocument({ margin: 48, size: 'A4' });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    try {
      render(doc);
    } catch (err) {
      reject(err);
      return;
    }
    doc.end();
  });
}

function drawHeader(
  doc: PDFDoc,
  title: string,
  subtitle: string
): void {
  doc.fillColor(COLORS.primary).fontSize(20).text(title, { align: 'left' });
  doc.moveDown(0.2);
  doc.fillColor(COLORS.muted).fontSize(11).text(subtitle);
  doc.moveDown(0.2);
  doc.fillColor(COLORS.muted).fontSize(9).text(`Generated ${new Date().toISOString()}`);
  doc.moveDown(0.6);
  doc
    .strokeColor(COLORS.rule)
    .lineWidth(0.5)
    .moveTo(doc.x, doc.y)
    .lineTo(doc.page.width - doc.page.margins.right, doc.y)
    .stroke();
  doc.moveDown(0.6);
  doc.fillColor(COLORS.text);
}

function drawStatGrid(
  doc: PDFDoc,
  stats: Array<{ label: string; value: string }>
): void {
  const colWidth = (doc.page.width - doc.page.margins.left - doc.page.margins.right) / stats.length;
  const startY = doc.y;
  stats.forEach((s, i) => {
    const x = doc.page.margins.left + i * colWidth;
    doc.fillColor(COLORS.muted).fontSize(9).text(s.label.toUpperCase(), x, startY, {
      width: colWidth - 8,
    });
    doc.fillColor(COLORS.text).fontSize(16).text(s.value, x, startY + 14, {
      width: colWidth - 8,
    });
  });
  doc.y = startY + 50;
  doc.x = doc.page.margins.left;
}

function drawTable(
  doc: PDFDoc,
  headers: string[],
  rows: Array<Array<string>>
): void {
  const fullWidth = doc.page.width - doc.page.margins.left - doc.page.margins.right;
  const colWidth = fullWidth / headers.length;
  const startX = doc.page.margins.left;
  let y = doc.y;
  doc.fillColor(COLORS.muted).fontSize(10);
  headers.forEach((h, i) => {
    doc.text(h, startX + i * colWidth, y, { width: colWidth - 6 });
  });
  y = doc.y + 4;
  doc.strokeColor(COLORS.rule).lineWidth(0.5).moveTo(startX, y).lineTo(startX + fullWidth, y).stroke();
  y += 6;
  doc.fillColor(COLORS.text).fontSize(10);
  for (const row of rows) {
    row.forEach((cell, i) => {
      doc.text(cell, startX + i * colWidth, y, { width: colWidth - 6 });
    });
    y = doc.y + 4;
  }
  doc.y = y + 4;
  doc.x = startX;
}

function drawFooter(doc: PDFDoc, pageNum: number): void {
  doc.fillColor(COLORS.muted).fontSize(8).text(
    `TrustCal · Phase 6 · page ${pageNum}`,
    doc.page.margins.left,
    doc.page.height - doc.page.margins.bottom + 12,
    { width: doc.page.width - doc.page.margins.left - doc.page.margins.right, align: 'center' }
  );
  void doc;
}

/**
 * Class PDF — header, stat grid (student count, attempts, accuracy, streak,
 * avg AI share), at-risk table (if any), weak topics table, top topics
 * table. One page typically fits for ≤ 30 students.
 */
export async function generateClassReport(opts: {
  cohort: Cohort;
  range: AnalyticsRange;
  studentCount: number;
  totalAttempts: number;
  accuracy: number | null;
  practiceStreak: number;
  avgAiShare: number | null;
  weakTopics: Array<{ topic: string; attempts: number; accuracy: number; students: number }>;
  topTopics: Array<{ topic: string; attempts: number }>;
  alerts: AtRiskAlert[];
}): Promise<Buffer> {
  return renderToBuffer((doc) => {
    let pageNum = 1;
    drawHeader(
      doc,
      `${opts.cohort.name} — Class report`,
      `${opts.cohort.institution ?? ''}${opts.cohort.academic_year ? ' · ' + opts.cohort.academic_year : ''}`.trim() ||
        'Cohort analytics'
    );
    doc.fontSize(10).fillColor(COLORS.muted).text(`Range: ${rangeLabel(opts.range)}`);
    doc.moveDown(0.6);

    drawStatGrid(doc, [
      { label: 'Students', value: String(opts.studentCount) },
      { label: 'Attempts', value: String(opts.totalAttempts) },
      { label: 'Accuracy', value: fmtPct(opts.accuracy) },
      { label: 'Avg streak (d)', value: String(opts.practiceStreak) },
      { label: 'Avg AI share', value: fmtPct(opts.avgAiShare) },
    ]);

    if (opts.alerts.length > 0) {
      doc.moveDown(0.6);
      doc.fillColor(COLORS.text).fontSize(12).text('At-risk alerts');
      doc.moveDown(0.2);
      drawTable(
        doc,
        ['Student', 'Reason', 'Metric', 'Threshold', 'Computed'],
        opts.alerts.slice(0, 10).map((a) => [
          a.student_id.slice(0, 8),
          a.reason,
          fmtNum(a.metric_value),
          fmtNum(a.threshold),
          datePart(a.computed_at),
        ])
      );
    }

    if (opts.weakTopics.length > 0) {
      doc.moveDown(0.6);
      doc.fillColor(COLORS.text).fontSize(12).text('Weak topics (class-wide)');
      doc.moveDown(0.2);
      drawTable(
        doc,
        ['Topic', 'Attempts', 'Accuracy', 'Students weak'],
        opts.weakTopics.map((t) => [
          t.topic,
          String(t.attempts),
          fmtPct(t.accuracy),
          String(t.students),
        ])
      );
    }

    if (opts.topTopics.length > 0) {
      doc.moveDown(0.6);
      doc.fillColor(COLORS.text).fontSize(12).text('Most-practiced topics');
      doc.moveDown(0.2);
      drawTable(
        doc,
        ['Topic', 'Attempts'],
        opts.topTopics.map((t) => [t.topic, String(t.attempts)])
      );
    }

    drawFooter(doc, pageNum);
    void pageNum;
  });
}

/**
 * Student PDF — header, stat grid (attempts, accuracy, streak, ai share),
 * accuracy-by-type table, weak topics table, 6-week trend table.
 */
export async function generateStudentReport(opts: {
  student: User;
  snapshot: PerformanceSnapshot;
  range: AnalyticsRange;
}): Promise<Buffer> {
  return renderToBuffer((doc) => {
    let pageNum = 1;
    drawHeader(
      doc,
      `${opts.student.name} — Performance report`,
      opts.student.email
    );
    doc.fontSize(10).fillColor(COLORS.muted).text(`Range: ${rangeLabel(opts.range)}`);
    doc.moveDown(0.6);

    drawStatGrid(doc, [
      { label: 'Attempts', value: String(opts.snapshot.total_attempts) },
      {
        label: 'Graded',
        value: String(opts.snapshot.total_graded_attempts),
      },
      {
        label: 'Streak (d)',
        value: String(opts.snapshot.streak_days),
      },
      {
        label: 'Pool: exam',
        value: fmtPct(opts.snapshot.pool_accuracy.find((p) => p.pool === 'exam')?.accuracy ?? null),
      },
      {
        label: 'Pool: ai',
        value: fmtPct(opts.snapshot.pool_accuracy.find((p) => p.pool === 'ai')?.accuracy ?? null),
      },
    ]);

    if (opts.snapshot.accuracy_by_type.length > 0) {
      doc.moveDown(0.6);
      doc.fillColor(COLORS.text).fontSize(12).text('Accuracy by question type');
      doc.moveDown(0.2);
      drawTable(
        doc,
        ['Type', 'Attempts', 'Accuracy', 'Auto-graded'],
        opts.snapshot.accuracy_by_type.map((t) => [
          t.question_type,
          String(t.attempts),
          t.auto_graded ? fmtPct(t.accuracy) : 'N/A',
          t.auto_graded ? 'Yes' : 'No',
        ])
      );
    }

    if (opts.snapshot.weak_topics.length > 0) {
      doc.moveDown(0.6);
      doc.fillColor(COLORS.text).fontSize(12).text('Weak topics');
      doc.moveDown(0.2);
      drawTable(
        doc,
        ['Topic', 'Attempts', 'Accuracy'],
        opts.snapshot.weak_topics.map((t) => [
          t.topic,
          String(t.attempts),
          fmtPct(t.accuracy),
        ])
      );
    }

    if (opts.snapshot.trend_weeks.length > 0) {
      doc.moveDown(0.6);
      doc.fillColor(COLORS.text).fontSize(12).text('Trend (last 6 weeks)');
      doc.moveDown(0.2);
      drawTable(
        doc,
        ['Week', 'Attempts', 'Accuracy'],
        opts.snapshot.trend_weeks.map((w) => [
          w.week_start,
          String(w.attempts),
          fmtPct(w.accuracy),
        ])
      );
    }

    drawFooter(doc, pageNum);
    void pageNum;
  });
}

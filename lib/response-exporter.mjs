// Pure, isomorphic exporter for open-ended student responses (Word, PDF, Google Docs, CSV)

function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function escapeCsvCell(val) {
  const s = String(val ?? '');
  if (/[",\r\n]/.test(s)) return `"${s.replaceAll('"', '""')}"`;
  return s;
}

export function sanitizeFilename(str, fallback = 'student-responses') {
  const clean = String(str || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return clean || fallback;
}

export function buildResponsesCsv({
  activityTitle = 'Starter Activity',
  rosterName = '',
  department = '',
  questionPrompt = '',
  responses = [],
}) {
  const header = ['Student Name', 'Written Response', 'Highlighted', 'Submitted At', 'Question', 'Class', 'Subject', 'Activity'];
  const rows = responses.map((r) => [
    r.student_name || 'Anonymous',
    r.answer_text || '',
    r.is_highlighted ? 'Yes' : 'No',
    r.updated_at || '',
    questionPrompt,
    rosterName,
    department,
    activityTitle,
  ]);
  const lines = [header, ...rows].map((row) => row.map(escapeCsvCell).join(','));
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}

export function buildResponsesPlainText({
  activityTitle = 'Starter Activity',
  rosterName = '',
  department = '',
  questionPrompt = '',
  answerGuide = '',
  modelAnswer = '',
  responses = [],
  dateStr = '',
}) {
  const lines = [
    activityTitle,
    [rosterName, department, dateStr].filter(Boolean).join(' • '),
    '',
    `Question: ${questionPrompt}`,
    '',
    `Student Responses (${responses.length})`,
    '----------------------------------------',
  ];
  for (const r of responses) {
    lines.push(`${r.student_name || 'Anonymous'}${r.is_highlighted ? ' ★' : ''}`);
    lines.push(String(r.answer_text || '').trim());
    lines.push('');
  }
  if (answerGuide) {
    lines.push('How to Answer (Teacher Reference):');
    lines.push(answerGuide);
    lines.push('');
  }
  if (modelAnswer) {
    lines.push('Model Answer (A-Level Standard):');
    lines.push(modelAnswer);
    lines.push('');
  }
  return lines.join('\n');
}

export function buildResponsesHtml(
  {
    activityTitle = 'Starter Activity',
    rosterName = '',
    department = '',
    questionPrompt = '',
    answerGuide = '',
    modelAnswer = '',
    responses = [],
    dateStr = '',
  },
  { forWord = false, forPrint = false } = {}
) {
  const metaLine = [rosterName, department, dateStr].filter(Boolean).map(escapeHtml).join(' &bull; ');

  const studentBlocks =
    responses.length === 0
      ? `<p style="color:#64748b;font-style:italic;">No student responses recorded.</p>`
      : responses
          .map(
            (r, i) => `
      <div class="resp-item" style="border:1px solid #cbd5e1;border-left:4px solid ${r.is_highlighted ? '#ca8a04' : '#2563eb'};border-radius:8px;padding:12px 16px;margin-bottom:12px;background:${r.is_highlighted ? '#fefce8' : '#ffffff'};page-break-inside:avoid;">
        <div style="font-size:11pt;font-weight:700;color:#0f172a;margin-bottom:6px;">
          ${i + 1}. ${escapeHtml(r.student_name || 'Anonymous')}${r.is_highlighted ? ' <span style="color:#a16207;font-size:9.5pt;">&#9733; Highlighted</span>' : ''}
        </div>
        <div style="font-size:10.5pt;color:#1e293b;line-height:1.5;white-space:pre-wrap;">${escapeHtml(r.answer_text || '')}</div>
      </div>`
          )
          .join('\n');

  const refBlocks =
    answerGuide || modelAnswer
      ? `
      <div style="margin-top:24px;padding-top:14px;border-top:2px solid #cbd5e1;page-break-inside:avoid;">
        <h2 style="font-size:12pt;color:#334155;margin:0 0 10px 0;">Teacher Reference</h2>
        ${
          answerGuide
            ? `<div style="background:#f8fafc;border:1px solid #bfdbfe;border-radius:8px;padding:10px 14px;margin-bottom:10px;">
                <div style="font-size:9.5pt;font-weight:700;color:#1d4ed8;text-transform:uppercase;margin-bottom:4px;">How to Answer (Structure, Knowledge &amp; A-Level Resources)</div>
                <div style="font-size:10pt;color:#1e293b;line-height:1.45;white-space:pre-wrap;">${escapeHtml(answerGuide)}</div>
              </div>`
            : ''
        }
        ${
          modelAnswer
            ? `<div style="background:#f0fdf4;border:1px solid #bbf7d0;border-radius:8px;padding:10px 14px;">
                <div style="font-size:9.5pt;font-weight:700;color:#15803d;text-transform:uppercase;margin-bottom:4px;">Model Answer (A-Level Standard)</div>
                <div style="font-size:10pt;color:#1e293b;line-height:1.45;white-space:pre-wrap;">${escapeHtml(modelAnswer)}</div>
              </div>`
            : ''
        }
      </div>`
      : '';

  const printToolbar = forPrint
    ? `<div class="no-print" style="display:flex;align-items:center;justify-content:space-between;background:#eff6ff;border:1px solid #93c5fd;border-radius:10px;padding:10px 16px;margin-bottom:18px;font-family:system-ui,-apple-system,sans-serif;">
        <span style="font-size:13px;font-weight:600;color:#1e40af;">Choose "Save as PDF" in the print dialog to download your PDF.</span>
        <button onclick="window.print()" style="background:#2563eb;color:#fff;border:none;border-radius:8px;padding:8px 14px;font-weight:700;cursor:pointer;">Save as PDF / Print</button>
      </div>`
    : '';

  const htmlAttrs = forWord
    ? `xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word" xmlns="http://www.w3.org/TR/REC-html40"`
    : `lang="en"`;

  return `<!DOCTYPE html>
<html ${htmlAttrs}>
<head>
  <meta charset="UTF-8" />
  <title>${escapeHtml(activityTitle)} — Student Responses</title>
  <style>
    @page { size: A4; margin: 16mm; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif;
      color: #0f172a;
      background: #ffffff;
      margin: 0;
      padding: ${forWord ? '0' : '24px'};
      max-width: 820px;
      margin-left: auto;
      margin-right: auto;
    }
    @media print {
      body { padding: 0; max-width: none; }
      .no-print { display: none !important; }
    }
  </style>
</head>
<body>
  ${printToolbar}
  <div style="border-bottom:2px solid #1d4ed8;padding-bottom:10px;margin-bottom:16px;">
    <h1 style="margin:0 0 4px 0;font-size:18pt;color:#0f172a;">${escapeHtml(activityTitle)}</h1>
    ${metaLine ? `<div style="font-size:10pt;color:#475569;font-weight:600;">${metaLine}</div>` : ''}
  </div>

  <div style="background:#eff6ff;border:1px solid #bfdbfe;border-radius:8px;padding:12px 16px;margin-bottom:18px;">
    <div style="font-size:9pt;font-weight:700;text-transform:uppercase;color:#1d4ed8;margin-bottom:4px;">Question</div>
    <div style="font-size:12pt;font-weight:700;color:#0f172a;line-height:1.35;">${escapeHtml(questionPrompt)}</div>
  </div>

  <h2 style="font-size:12.5pt;color:#0f172a;margin:0 0 12px 0;">Student Written Responses (${responses.length})</h2>
  ${studentBlocks}
  ${refBlocks}
</body>
</html>`;
}

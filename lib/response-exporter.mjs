// Pure, isomorphic exporter for open-ended student responses (Word, PDF, Google Docs, CSV)
// Supports single-response export, side-by-side Before & After (v1 vs v2) with word-level diff
// highlighting, and student "What I Learnt" reflections.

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

export function hasUpdatedPhoto(r) {
  const first = String(r?.initial_photo_data_url ?? '').trim();
  const second = String(r?.photo_data_url ?? '').trim();
  return Boolean(first && second && first !== second);
}

export function hasUpdatedResponse(r) {
  const first = String(r?.initial_answer_text ?? '').trim();
  const second = String(r?.answer_text ?? '').trim();
  const textUpdated = Boolean(first && second && first !== second);
  return textUpdated || hasUpdatedPhoto(r);
}

/**
 * Computes a clean word-level diff between v1 (first draft) and v2 (updated draft)
 * using LCS on word tokens (case-insensitive matching for stability).
 * Returns { beforeHtml, afterHtml } with removed/added spans clearly highlighted.
 */
export function renderWordDiffHtml(v1, v2) {
  const aText = String(v1 ?? '');
  const bText = String(v2 ?? '');
  if (!aText.trim() || !bText.trim() || aText.trim() === bText.trim()) {
    return { beforeHtml: escapeHtml(aText), afterHtml: escapeHtml(bText) };
  }

  const tokenize = (s) => s.split(/(\s+)/).filter((t) => t.length > 0);
  const aTokens = tokenize(aText);
  const bTokens = tokenize(bText);

  // Guard against extremely long texts for O(m*n) LCS
  if (aTokens.length * bTokens.length > 120000) {
    return { beforeHtml: escapeHtml(aText), afterHtml: escapeHtml(bText) };
  }

  const m = aTokens.length;
  const n = bTokens.length;
  const norm = (t) => (/^\s+$/.test(t) ? ' ' : t.toLowerCase().replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '') || t.toLowerCase());
  const aNorm = aTokens.map(norm);
  const bNorm = bTokens.map(norm);

  const dp = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (aNorm[i] === bNorm[j]) dp[i][j] = dp[i + 1][j + 1] + 1;
      else dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
    }
  }

  const aKeep = new Uint8Array(m);
  const bKeep = new Uint8Array(n);
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (aNorm[i] === bNorm[j]) {
      aKeep[i] = 1;
      bKeep[j] = 1;
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      i++;
    } else {
      j++;
    }
  }

  const renderSide = (tokens, keep, tag, style) => {
    let out = '';
    let idx = 0;
    while (idx < tokens.length) {
      if (keep[idx] || /^\s+$/.test(tokens[idx])) {
        out += escapeHtml(tokens[idx]);
        idx++;
      } else {
        let chunk = '';
        while (idx < tokens.length && !keep[idx]) {
          chunk += tokens[idx];
          idx++;
        }
        const trimmed = chunk.trim();
        if (!trimmed) {
          out += escapeHtml(chunk);
        } else {
          const lead = chunk.match(/^\s*/)[0];
          const trail = chunk.match(/\s*$/)[0];
          out += `${escapeHtml(lead)}<${tag} style="${style}">${escapeHtml(trimmed)}</${tag}>${escapeHtml(trail)}`;
        }
      }
    }
    return out;
  };

  return {
    beforeHtml: renderSide(
      aTokens,
      aKeep,
      'del',
      'background:#fee2e2;color:#991b1b;text-decoration:line-through;padding:0 2px;border-radius:3px;'
    ),
    afterHtml: renderSide(
      bTokens,
      bKeep,
      'ins',
      'background:#bbf7d0;color:#14532d;text-decoration:none;font-weight:700;padding:0 2px;border-radius:3px;'
    ),
  };
}

export function sanitizeFilename(str, fallback = 'student-responses') {
  const clean = String(str || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return clean || fallback;
}

function cleanTyped(val) {
  const s = String(val ?? '').trim();
  return s === '[Handwritten work photo]' ? '' : s;
}

function getEffectiveFirst(r) {
  const typed = cleanTyped(r.initial_answer_text ?? r.answer_text ?? '');
  const transcript = String(r.initial_photo_transcript || r.photo_transcript || '').trim();
  if (typed && transcript && typed !== transcript) return { text: `${typed}\n\n${transcript}`, fromPhoto: true };
  if (transcript) return { text: transcript, fromPhoto: true };
  return { text: typed, fromPhoto: false };
}

function getEffectiveSecond(r) {
  const typed = cleanTyped(r.answer_text ?? '');
  const transcript = String(r.photo_transcript || '').trim();
  if (typed && transcript && typed !== transcript) return { text: `${typed}\n\n${transcript}`, fromPhoto: true };
  if (transcript) return { text: transcript, fromPhoto: true };
  return { text: typed, fromPhoto: false };
}

function getEffectiveDeconstructRewrite(r) {
  const originalSample = cleanTyped(r.initial_answer_text ?? '');
  const typed = cleanTyped(r.answer_text ?? '');
  const transcript = String(r.photo_transcript || r.initial_photo_transcript || '').trim();
  const typedIsUneditedSample = Boolean(originalSample && typed && typed === originalSample);
  if (transcript) {
    if (typed && !typedIsUneditedSample && typed !== transcript) {
      return { text: `${typed}\n\n${transcript}`, fromPhoto: true };
    }
    return { text: transcript, fromPhoto: true };
  }
  return { text: typed, fromPhoto: false };
}

export function buildResponsesCsv(
  {
    activityTitle = 'Starter Activity',
    rosterName = '',
    department = '',
    questionPrompt = '',
    responses = [],
  },
  { comparison = false, deconstruct = false } = {}
) {
  if (comparison || deconstruct) {
    const header = [
      'Student Name',
      deconstruct ? 'Original Sample Answer' : '1st Response (Start of Lesson)',
      deconstruct ? 'Student Rewritten Answer' : '2nd Response (End of Lesson)',
      deconstruct ? 'What I Fixed / Improved' : 'What I Learnt During the Lesson',
      'Updated',
      'Highlighted',
      'Submitted At',
      'Question',
      'Class',
      'Subject',
      'Activity',
    ];
    const rows = responses.map((r) => {
      const updated = hasUpdatedResponse(r);
      const first = deconstruct ? cleanTyped(r.initial_answer_text ?? '') : getEffectiveFirst(r).text;
      const second = deconstruct ? getEffectiveDeconstructRewrite(r).text : updated ? getEffectiveSecond(r).text : '';
      return [
        r.student_name || 'Anonymous',
        first,
        second,
        r.reflection_text || '',
        updated ? 'Yes' : 'No',
        r.is_highlighted ? 'Yes' : 'No',
        r.updated_at || '',
        questionPrompt,
        rosterName,
        department,
        activityTitle,
      ];
    });
    const lines = [header, ...rows].map((row) => row.map(escapeCsvCell).join(','));
    return '\uFEFF' + lines.join('\r\n') + '\r\n';
  }

  const header = ['Student Name', 'Written Response', 'Highlighted', 'Submitted At', 'Question', 'Class', 'Subject', 'Activity'];
  const rows = responses.map((r) => [
    r.student_name || 'Anonymous',
    getEffectiveSecond(r).text || r.answer_text || '',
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

export function buildResponsesPlainText(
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
  { comparison = false, deconstruct = false } = {}
) {
  const useGrid = comparison || deconstruct;
  const lines = [
    deconstruct
      ? `${activityTitle} — Deconstruct Response Grid`
      : comparison
        ? `${activityTitle} — Before & After Comparison`
        : activityTitle,
    [rosterName, department, dateStr].filter(Boolean).join(' • '),
    '',
    `Question: ${questionPrompt}`,
    '',
    deconstruct
      ? `Student Rewrites (${responses.length})`
      : comparison
        ? `Student Progress Comparison (${responses.length})`
        : `Student Responses (${responses.length})`,
    '----------------------------------------',
  ];
  for (const r of responses) {
    lines.push(`${r.student_name || 'Anonymous'}${r.is_highlighted ? ' ★' : ''}`);
    if (useGrid) {
      const updated = hasUpdatedResponse(r);
      const first = deconstruct ? cleanTyped(r.initial_answer_text ?? '') : getEffectiveFirst(r).text;
      const second = deconstruct ? getEffectiveDeconstructRewrite(r).text : updated ? getEffectiveSecond(r).text : '(Not updated yet)';
      lines.push(`${deconstruct ? 'Original Sample Answer' : '1st Response (Start of Lesson)'}: ${first}`);
      lines.push(`${deconstruct ? 'Student Rewritten Answer' : '2nd Response (End of Lesson)'}: ${second}`);
      if (r.reflection_text && String(r.reflection_text).trim()) {
        lines.push(`${deconstruct ? 'What I Fixed / Improved' : 'What I Learnt During the Lesson'}: ${String(r.reflection_text).trim()}`);
      }
    } else {
      lines.push(getEffectiveSecond(r).text || String(r.answer_text || '').trim());
    }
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
  { forWord = false, forPrint = false, comparison = false, deconstruct = false } = {}
) {
  const metaLine = [rosterName, department, dateStr].filter(Boolean).map(escapeHtml).join(' &bull; ');
  const useGrid = comparison || deconstruct;
  const col1Title = deconstruct ? 'Original Sample Answer' : '1st Response (Start of Lesson)';
  const col2TitleBase = deconstruct ? 'Student Rewritten Answer' : '2nd Response (End of Lesson';
  const reflHeading = deconstruct ? 'What I Fixed / Improved' : 'What I Learnt During the Lesson';

  const studentBlocks =
    responses.length === 0
      ? `<p style="color:#64748b;font-style:italic;">No student responses recorded.</p>`
      : useGrid
        ? responses
            .map((r, i) => {
              const updated = hasUpdatedResponse(r);
              const firstEff = deconstruct
                ? { text: cleanTyped(r.initial_answer_text ?? ''), fromPhoto: false }
                : getEffectiveFirst(r);
              const secondEff = deconstruct ? getEffectiveDeconstructRewrite(r) : getEffectiveSecond(r);
              const firstText = firstEff.text;
              const secondText = secondEff.text;
              const textUpdated = Boolean(firstText.trim() && secondText.trim() && firstText.trim() !== secondText.trim());
              const diff = textUpdated
                ? renderWordDiffHtml(firstText, secondText)
                : { beforeHtml: escapeHtml(firstText), afterHtml: deconstruct ? escapeHtml(secondText) : '' };
              const rawFirstPhoto = r.initial_photo_data_url || r.photo_data_url || '';
              const rawSecondPhoto = hasUpdatedPhoto(r) ? r.photo_data_url : '';
              const col1Photo = deconstruct ? '' : rawFirstPhoto;
              const col2Photos = deconstruct
                ? [rawFirstPhoto, rawSecondPhoto].filter((p, idx, arr) => Boolean(p) && arr.indexOf(p) === idx)
                : rawSecondPhoto
                  ? [rawSecondPhoto]
                  : [];
              const reflection = String(r.reflection_text || '').trim();
              const photoTag = `<div style="font-size:8pt;font-weight:700;color:#0f766e;text-transform:uppercase;margin-bottom:3px;">Transcribed from Handwritten Photo</div>`;
              const col1Content = [
                diff.beforeHtml ? `${firstEff.fromPhoto ? photoTag : ''}<div>${diff.beforeHtml}</div>` : '',
                col1Photo ? `<div style="margin-top:${diff.beforeHtml ? '8px' : '0'};"><img src="${col1Photo}" alt="1st handwritten work" style="max-width:100%;max-height:300px;border-radius:6px;border:1px solid #cbd5e1;" /></div>` : '',
              ]
                .filter(Boolean)
                .join('') || '<em>No response</em>';
              const col2Content = [
                diff.afterHtml ? `${secondEff.fromPhoto ? photoTag : ''}<div>${diff.afterHtml}</div>` : '',
                ...col2Photos.map(
                  (photoUrl, pi) =>
                    `<div style="margin-top:${diff.afterHtml || pi > 0 ? '8px' : '0'};"><img src="${photoUrl}" alt="Student handwritten work" style="max-width:100%;max-height:300px;border-radius:6px;border:1px solid #cbd5e1;" /></div>`
                ),
              ]
                .filter(Boolean)
                .join('') || '<em>Not updated yet</em>';
              const col2Title = deconstruct
                ? `${col2TitleBase}${textUpdated ? ' — Improvements Highlighted' : ''}`
                : `${col2TitleBase}${textUpdated ? ' — Changes Highlighted' : ''})`;
              return `
      <table style="width:100%;border-collapse:collapse;margin-bottom:16px;border:1px solid #cbd5e1;page-break-inside:avoid;">
        <thead>
          <tr>
            <th colspan="2" style="text-align:left;padding:8px 12px;background:#f1f5f9;border-bottom:1px solid #cbd5e1;font-size:11pt;color:#0f172a;">
              ${i + 1}. ${escapeHtml(r.student_name || 'Anonymous')}${r.is_highlighted ? ' <span style="color:#a16207;font-size:9.5pt;">&#9733; Highlighted</span>' : ''}${updated ? ' <span style="color:#15803d;font-size:9pt;">(Rewritten)</span>' : ''}
            </th>
          </tr>
          <tr>
            <th style="width:50%;text-align:left;padding:6px 12px;background:#eff6ff;border-bottom:1px solid #cbd5e1;border-right:1px solid #cbd5e1;font-size:9pt;text-transform:uppercase;color:#1d4ed8;">${col1Title}</th>
            <th style="width:50%;text-align:left;padding:6px 12px;background:#f0fdf4;border-bottom:1px solid #cbd5e1;font-size:9pt;text-transform:uppercase;color:#15803d;">${col2Title}</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td style="width:50%;vertical-align:top;padding:10px 12px;border-right:1px solid #cbd5e1;border-bottom:1px solid #cbd5e1;font-size:10pt;color:#1e293b;line-height:1.5;white-space:pre-wrap;">${col1Content}</td>
            <td style="width:50%;vertical-align:top;padding:10px 12px;background:${updated || deconstruct ? '#f0fdf4' : '#f8fafc'};border-bottom:1px solid #cbd5e1;font-size:10pt;color:${updated || deconstruct ? '#1e293b' : '#64748b'};line-height:1.5;white-space:pre-wrap;">${col2Content}</td>
          </tr>
          <tr>
            <td colspan="2" style="padding:9px 12px;background:#fffbeb;font-size:10pt;color:#1e293b;line-height:1.45;white-space:pre-wrap;">
              <div style="font-size:8.5pt;font-weight:700;text-transform:uppercase;color:#b45309;margin-bottom:3px;">${reflHeading}</div>
              ${reflection ? escapeHtml(reflection) : '<em style="color:#64748b;">No note submitted</em>'}
            </td>
          </tr>
        </tbody>
      </table>`;
            })
            .join('\n')
        : responses
            .map((r, i) => {
              const eff = getEffectiveSecond(r);
              return `
      <div class="resp-item" style="border:1px solid #cbd5e1;border-left:4px solid ${r.is_highlighted ? '#ca8a04' : '#2563eb'};border-radius:8px;padding:12px 16px;margin-bottom:12px;background:${r.is_highlighted ? '#fefce8' : '#ffffff'};page-break-inside:avoid;">
        <div style="font-size:11pt;font-weight:700;color:#0f172a;margin-bottom:6px;">
          ${i + 1}. ${escapeHtml(r.student_name || 'Anonymous')}${r.is_highlighted ? ' <span style="color:#a16207;font-size:9.5pt;">&#9733; Highlighted</span>' : ''}
        </div>
        ${eff.fromPhoto ? `<div style="font-size:8.5pt;font-weight:700;color:#0f766e;text-transform:uppercase;margin-bottom:4px;">Transcribed from Handwritten Photo</div>` : ''}
        ${eff.text ? `<div style="font-size:10.5pt;color:#1e293b;line-height:1.5;white-space:pre-wrap;">${escapeHtml(eff.text)}</div>` : ''}
        ${r.photo_data_url ? `<div style="margin-top:8px;"><img src="${r.photo_data_url}" alt="Handwritten work" style="max-width:100%;max-height:360px;border-radius:6px;border:1px solid #cbd5e1;" /></div>` : ''}
      </div>`;
            })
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

  const headingTitle = comparison ? `${activityTitle} — Before & After Comparison` : activityTitle;

  return `<!DOCTYPE html>
<html ${htmlAttrs}>
<head>
  <meta charset="UTF-8" />
  <title>${escapeHtml(headingTitle)}</title>
  <style>
    @page { size: A4; margin: 16mm; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif;
      color: #0f172a;
      background: #ffffff;
      margin: 0;
      padding: ${forWord ? '0' : '24px'};
      max-width: 860px;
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
    <h1 style="margin:0 0 4px 0;font-size:18pt;color:#0f172a;">${escapeHtml(headingTitle)}</h1>
    ${metaLine ? `<div style="font-size:10pt;color:#475569;font-weight:600;">${metaLine}</div>` : ''}
  </div>

  <div style="background:#eff6ff;border:1px solid #bfdbfe;border-radius:8px;padding:12px 16px;margin-bottom:18px;">
    <div style="font-size:9pt;font-weight:700;text-transform:uppercase;color:#1d4ed8;margin-bottom:4px;">Question</div>
    <div style="font-size:12pt;font-weight:700;color:#0f172a;line-height:1.35;">${escapeHtml(questionPrompt)}</div>
  </div>

  <h2 style="font-size:12.5pt;color:#0f172a;margin:0 0 12px 0;">${comparison ? `Student Progress Comparison — Before &amp; After (${responses.length})` : `Student Written Responses (${responses.length})`}</h2>
  ${studentBlocks}
  ${refBlocks}
</body>
</html>`;
}

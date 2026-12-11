/**
 * Browser download, print, and clipboard adapter for Teacher Console
 * exports and College Gemini handwriting transcription.
 */

import {
  buildExportJob,
  mapHandwritingReplyToUpdates,
  prepareHandwritingBatch,
} from '/lib/teacher-export.mjs';

export { mapHandwritingReplyToUpdates };

export function triggerFileDownload(content, mime, filename) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function executeExport({ sessionState, question, fmt, comparisonChecked = false, isStretch = false }) {
  const dateStr = new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  const job = buildExportJob({ sessionState, question, comparisonChecked, isStretch, dateStr });
  if (!job) return '';
  if (job.empty) return 'No student responses to export yet.';

  const count = job.responses.length;
  const label = job.isDeconstruct ? 'deconstruct rewrite' : job.comparison ? 'before & after comparison' : 'response';
  const plural = count === 1 ? '' : 's';

  if (fmt === 'csv') {
    triggerFileDownload(job.renderCsv(), 'text/csv;charset=utf-8;', `${job.baseName}.csv`);
    return `Downloaded ${count} ${label}${plural} as CSV.`;
  }
  if (fmt === 'word') {
    triggerFileDownload(job.renderWordHtml(), 'application/msword;charset=utf-8;', `${job.baseName}.doc`);
    return `Downloaded ${count} ${label}${plural} as a Word document (.doc).`;
  }
  if (fmt === 'pdf') {
    const win = window.open('', '_blank');
    if (win) {
      win.document.open();
      win.document.write(job.renderPrintHtml());
      win.document.close();
      win.focus();
      setTimeout(() => {
        try {
          win.print();
        } catch {
          /* ignore */
        }
      }, 250);
      return 'Opened print-ready PDF view — choose "Save as PDF" in the print dialog.';
    }
    return 'Pop-up blocked — allow pop-ups for this site to export PDF.';
  }
  if (fmt === 'gdoc') {
    const { html, plain } = job.renderGdocBundle();
    let copied = false;
    try {
      if (navigator.clipboard && window.ClipboardItem) {
        await navigator.clipboard.write([
          new ClipboardItem({
            'text/html': new Blob([html], { type: 'text/html' }),
            'text/plain': new Blob([plain], { type: 'text/plain' }),
          }),
        ]);
        copied = true;
      } else if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(plain);
        copied = true;
      }
    } catch {
      try {
        await navigator.clipboard.writeText(plain);
        copied = true;
      } catch {
        /* ignore */
      }
    }
    window.open('https://docs.new', '_blank', 'noopener,noreferrer');
    return copied
      ? 'Formatted responses copied & opening a new Google Doc — press Cmd+V / Ctrl+V to paste!'
      : 'Opening a new Google Doc — if clipboard was blocked, download Word (.doc) and upload to Google Drive.';
  }
  return '';
}

export async function launchHandwritingBatch({ sessionState, question, responses, tidyEverydayWords }) {
  const prepared = prepareHandwritingBatch({ sessionState, question, responses, tidyEverydayWords });
  if (!prepared) {
    return { ok: false, error: 'No handwritten photos found to transcribe.' };
  }
  prepared.pdfFiles.forEach((file, idx) => {
    setTimeout(() => triggerFileDownload(file.bytes, 'application/pdf', file.filename), idx * 250);
  });
  try {
    await navigator.clipboard.writeText(prepared.prompt);
  } catch {
    /* ignore */
  }
  window.open('https://gemini.google.com/app', '_blank', 'noopener,noreferrer');
  return { ok: true, items: prepared.items, statusMessage: prepared.statusMessage };
}

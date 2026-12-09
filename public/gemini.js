// Browser clipboard adapter + re-export of shared isomorphic Gemini parser
export {
  buildGeminiPrompt,
  extractBalancedJson,
  parseGeminiOutput,
} from '/lib/gemini-parser.mjs';
import { buildGeminiPrompt, parseGeminiOutput } from '/lib/gemini-parser.mjs';

export async function copyToClipboardSafe(text) {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // fall through to execCommand
    }
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

export async function launchGemini(opts, openWindow = true) {
  const prompt = buildGeminiPrompt(opts);
  const copied = await copyToClipboardSafe(prompt);
  let popupOpened = false;
  if (openWindow) {
    const a = document.createElement('a');
    a.href = 'https://gemini.google.com/app';
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    popupOpened = true;
  }
  return { prompt, copied, popupOpened };
}

export async function importFromClipboard(fallbackTopic) {
  if (!navigator.clipboard || !navigator.clipboard.readText) {
    throw new Error('Browser blocked clipboard read — click the paste box and press Ctrl+V / Cmd+V instead.');
  }
  const raw = await navigator.clipboard.readText();
  return parseGeminiOutput(raw, fallbackTopic);
}

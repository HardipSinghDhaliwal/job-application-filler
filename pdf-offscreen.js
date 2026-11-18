pdfjsLib.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL('vendor/pdfjs/pdf.worker.min.js');

function decodePdfBase64(value) {
  const binary = atob(String(value || '').replace(/^data:application\/pdf;base64,/i, '').replace(/\s+/g, ''));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

async function extractPdfText(pdfBase64, maxChars) {
  const limit = Math.max(300, Math.min(Number(maxChars) || 20000, 250000));
  const documentHandle = await pdfjsLib.getDocument({
    data: decodePdfBase64(pdfBase64),
    disableFontFace: true,
    isEvalSupported: false
  }).promise;
  try {
    const pages = [];
    let length = 0;
    for (let pageNumber = 1; pageNumber <= documentHandle.numPages && length < limit; pageNumber++) {
      const page = await documentHandle.getPage(pageNumber);
      const content = await page.getTextContent();
      let pageText = '';
      for (const item of content.items || []) {
        if (!item || typeof item.str !== 'string') continue;
        pageText += item.str;
        pageText += item.hasEOL ? '\n' : ' ';
      }
      pages.push(pageText.replace(/[ \t]+\n/g, '\n').replace(/[ \t]{2,}/g, ' ').trim());
      length += pageText.length + 2;
      page.cleanup();
    }
    return { text: pages.join('\n\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, limit), pages: documentHandle.numPages };
  } finally {
    await documentHandle.destroy().catch(() => {});
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.target !== 'pdf-offscreen' || message?.type !== 'PARSE_PDF_TEXT') return false;
  extractPdfText(message.pdfBase64, message.maxChars)
    .then(({ text, pages }) => sendResponse({ text, pages }))
    .catch(error => sendResponse({ error: error.message || String(error) }));
  return true;
});

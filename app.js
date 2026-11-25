// pdf.js is used only to rasterize pages; all later processing works on the bitmaps.
pdfjsLib.GlobalWorkerOptions.workerSrc =
  'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';

const RENDER_SCALE = 2; // 2 x 72 dpi = 144 dpi bitmaps

const drop = document.getElementById('drop');
const fileInput = document.getElementById('file');
const pagesEl = document.getElementById('pages');
const loader = document.getElementById('loader');
const filenameEl = document.getElementById('filename');

fileInput.addEventListener('change', () => {
  if (fileInput.files[0]) loadPdf(fileInput.files[0]);
});

// Accept drops anywhere in the window, so a near miss doesn't make the browser open the PDF itself.
window.addEventListener('dragover', (e) => {
  e.preventDefault();
  drop.classList.add('over');
});
window.addEventListener('dragleave', (e) => {
  if (!e.relatedTarget) drop.classList.remove('over');
});
window.addEventListener('drop', (e) => {
  e.preventDefault();
  drop.classList.remove('over');
  const file = e.dataTransfer.files[0];
  if (file) loadPdf(file);
});

async function loadPdf(file) {
  pagesEl.textContent = '';
  let pdf;
  try {
    const data = new Uint8Array(await file.arrayBuffer());
    pdf = await pdfjsLib.getDocument({ data }).promise;
  } catch (err) {
    pagesEl.textContent = `Could not open ${file.name}: ${err.message}`;
    return;
  }
  // Hide the loader once a PDF is open; clicking the header brings it back.
  filenameEl.textContent = file.name;
  loader.open = false;
  for (let n = 1; n <= pdf.numPages; n++) {
    const page = await pdf.getPage(n);
    const viewport = page.getViewport({ scale: RENDER_SCALE });
    const canvas = document.createElement('canvas');
    canvas.width = viewport.width;
    canvas.height = viewport.height;
    canvas.style.width = viewport.width / RENDER_SCALE + 'px';
    pagesEl.appendChild(canvas);
    await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
  }
}

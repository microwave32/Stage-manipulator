'use strict';
/** Settings > Stills: upload pictures, choose which one the STILL button shows. */
(function () {
  const Hub = (window.Hub = window.Hub || {});
  const h = Hub.h;
  const MAX_W = 1920;
  const MAX_H = 1080;

  function toBase64(bytes) {
    let out = '';
    for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(out);
  }

  // Re-draws the picture on a canvas: it is shrunk to fit 1920x1080, and anything odd inside the file is dropped.
  async function prepare(file) {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, MAX_W / bmp.width, MAX_H / bmp.height);
    const w = Math.max(1, Math.round(bmp.width * scale));
    const hgt = Math.max(1, Math.round(bmp.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = hgt;
    const c = canvas.getContext('2d');
    c.drawImage(bmp, 0, 0, w, hgt);
    bmp.close();
    const png = file.type === 'image/png';
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, png ? 'image/png' : 'image/jpeg', 0.92));
    if (!blob) throw new Error('This picture could not be read');
    return new Uint8Array(await blob.arrayBuffer());
  }

  async function sendToAtem(still, status) {
    const res = (Hub.snapshot && Hub.snapshot.stillResolution) || { width: 1920, height: 1080 };
    const W = res.width;
    const H = res.height;
    const img = new Image();
    img.src = still.url;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const c = canvas.getContext('2d');
    c.fillStyle = '#000';
    c.fillRect(0, 0, W, H);
    const k = Math.min(W / img.naturalWidth, H / img.naturalHeight);
    const dw = img.naturalWidth * k;
    const dh = img.naturalHeight * k;
    c.drawImage(img, (W - dw) / 2, (H - dh) / 2, dw, dh);
    const px = c.getImageData(0, 0, W, H).data;
    status.textContent = 'Sending to the ATEM...';
    const r = await window.hub.atemUploadStill(W, H, toBase64(new Uint8Array(px.buffer, px.byteOffset, px.byteLength)));
    status.textContent = r.ok ? 'Sent. The STILL button now shows this picture from Media Player 1.' : 'Could not send it: ' + r.error;
    status.classList.toggle('bad', !r.ok);
  }

  Hub.renderStillsPane = function () {
    const { list, activeId } = Hub.stills();
    const status = h('div', { class: 'hint', role: 'status' }, '');
    const file = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif', class: 'file-input', 'aria-label': 'Choose a picture' });
    const uploadBtn = h('button', { class: 'btn small accent', type: 'button' }, 'Upload a still');
    uploadBtn.addEventListener('click', async () => {
      const f = file.files && file.files[0];
      if (!f) return (status.textContent = 'Choose a picture first.');
      if (f.size > 30 * 1024 * 1024) return (status.textContent = 'That picture is over 30 MB. Choose a smaller one.');
      status.classList.remove('bad');
      status.textContent = 'Uploading...';
      try {
        const bytes = await prepare(f);
        const r = await window.hub.uploadStill(f.name, toBase64(bytes));
        status.textContent = r.ok ? 'Added.' : 'Not added: ' + r.error;
        status.classList.toggle('bad', !r.ok);
        file.value = '';
      } catch (err) {
        status.textContent = 'Not added: ' + err.message;
        status.classList.add('bad');
      }
    });

    const atemUp = !Hub.isVirtual() && Hub.snapshot && Hub.snapshot.connected;
    const rows = list.map((s) => {
      const url = '/stills/' + s.id + '.' + s.ext;
      const radio = h('input', { type: 'radio', name: 'active-still', id: 'still-' + s.id, checked: s.id === activeId });
      radio.addEventListener('change', () => window.hub.setActiveStill(s.id));
      return h(
        'div',
        { class: 'still-row' },
        h('img', { class: 'still-thumb', src: url, alt: '' }),
        h('div', { class: 'still-info' }, h('label', { for: 'still-' + s.id }, s.name), h('span', { class: 'hint' }, s.id === activeId ? 'Shown by the STILL button' : '')),
        h('div', { class: 'still-actions' }, radio,
          atemUp ? h('button', { class: 'btn small', type: 'button', onclick: () => sendToAtem({ url }, status).catch((e) => ((status.textContent = 'Could not send it: ' + e.message), status.classList.add('bad'))) }, 'Send to ATEM') : null,
          Hub.confirmButton('Remove', 'Click again to remove', () => window.hub.removeStill(s.id)))
      );
    });

    return [
      h('div', { class: 'pane-head' }, h('h3', null, 'Stills')),
      h('div', { class: 'hint' }, 'Upload pictures such as a welcome slide or "We will be right back". The STILL button in the switcher shows the one you pick here. JPEG and PNG work best. Up to 8 stills; large pictures are shrunk to fit 1920x1080.'),
      h('div', { class: 'row' }, file, uploadBtn),
      status,
      ...(rows.length ? rows : [h('p', { class: 'hint' }, 'No stills yet.')]),
      Hub.isVirtual()
        ? h('div', { class: 'hint' }, 'The virtual switcher shows the still straight from this computer.')
        : h('div', { class: 'hint' }, 'With an ATEM, the STILL button selects Media Player 1. Use "Send to ATEM" to put the picture there (needs an ATEM that is connected; this part is untested on real hardware). You can also load stills with ATEM Software Control.')
    ];
  };
})();

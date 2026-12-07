document.documentElement.classList.add('mr-js');

const menu = document.querySelector('.mr-menu-toggle');
const navigation = document.querySelector('#navigation');
menu.addEventListener('click', () => {
  const expanded = menu.getAttribute('aria-expanded') === 'true';
  menu.setAttribute('aria-expanded', String(!expanded));
  navigation.classList.toggle('mr-is-open', !expanded);
});
navigation.querySelectorAll('a').forEach(link => link.addEventListener('click', () => {
  menu.setAttribute('aria-expanded', 'false');
  navigation.classList.remove('mr-is-open');
}));
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && navigation.classList.contains('mr-is-open')) {
    menu.setAttribute('aria-expanded', 'false');
    navigation.classList.remove('mr-is-open');
    menu.focus();
  }
});

const viewer = document.querySelector('.mr-image-viewer');
const viewerImage = viewer.querySelector('img');
let lastImageLink;
if (typeof viewer.showModal === 'function') {
  document.querySelectorAll('[data-lightbox]').forEach(link => link.addEventListener('click', event => {
    event.preventDefault();
    lastImageLink = link;
    viewerImage.src = link.href;
    viewerImage.alt = link.querySelector('img').alt;
    viewer.showModal();
    document.body.classList.add('mr-modal-open');
    viewer.querySelector('.mr-viewer-scroll').scrollTo(0, 0);
  }));
  viewer.querySelector('.mr-close-viewer').addEventListener('click', () => viewer.close());
  viewer.addEventListener('click', event => {
    const rect = viewer.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) viewer.close();
  });
  viewer.addEventListener('close', () => {
    document.body.classList.remove('mr-modal-open');
    lastImageLink?.focus({preventScroll: true});
  });
}

document.querySelector('.mr-back-top').addEventListener('click', () => {
  window.scrollTo({top: 0, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth'});
});



const downloadDialog = document.querySelector('.mr-download-dialog');
const qrAssets = {"android": {"src": "images/20261101a589206092eba523.webp", "url": "https://mineradioplay.cn/go/android"}, "windows": {"src": "images/202611017d67a4db2c6d2a96.webp", "url": "https://mineradioplay.cn/go/windows"}, "macos": {"src": "images/20261101750bed672c95d6fd.webp", "url": "https://mineradioplay.cn/go/macos"}};
const platformNames = {android: '安卓', windows: 'Windows', macos: 'macOS'};
const mobileDevice = () => navigator.userAgentData?.mobile || /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const preferredPlatform = () => mobileDevice() ? 'android' : /Mac/i.test(navigator.platform) ? 'macos' : 'windows';
let downloadTrigger;
function setDownloadPlatform(platform) {
  const img = downloadDialog.querySelector('.mr-download-qr');
  img.src = qrAssets[platform].src;
  img.alt = `扫描二维码下载 Mineradio ${platformNames[platform]}版`;
  downloadDialog.querySelector('#qr-platform').textContent = `${platformNames[platform]}下载`;
  downloadDialog.querySelectorAll('[data-qr-platform]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.qrPlatform === platform)));
}
document.querySelectorAll('[data-download]').forEach(link => {
  const platform = link.dataset.download === 'auto' ? preferredPlatform() : link.dataset.download;
  link.setAttribute('href', `/go/${platform}`);
  link.addEventListener('click', event => {
    if (mobileDevice() || typeof downloadDialog.showModal !== 'function' || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    downloadTrigger = link;
    setDownloadPlatform(platform);
    downloadDialog.showModal();
    document.body.classList.add('mr-modal-open');
  });
});
downloadDialog.querySelectorAll('[data-qr-platform]').forEach(button => button.addEventListener('click', () => setDownloadPlatform(button.dataset.qrPlatform)));
downloadDialog.querySelector('.mr-close-download').addEventListener('click', () => downloadDialog.close());
downloadDialog.addEventListener('click', event => {
  if (event.target !== downloadDialog) return;
  const rect = downloadDialog.getBoundingClientRect();
  if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) downloadDialog.close();
});
downloadDialog.addEventListener('close', () => {
  document.body.classList.remove('mr-modal-open');
  downloadTrigger?.focus({preventScroll: true});
});

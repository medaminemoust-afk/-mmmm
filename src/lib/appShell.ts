/** Zellige star with an equalizer inside it — small enough to inline, crisp at any size. */
const ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" rx="112" fill="#1b2f9e"/><g fill="none" stroke="#f6b93b" stroke-width="22" stroke-linejoin="round"><rect x="146" y="146" width="220" height="220"/><rect x="146" y="146" width="220" height="220" transform="rotate(45 256 256)"/></g><g fill="#f6b93b"><rect x="196" y="252" width="26" height="64" rx="13"/><rect x="243" y="214" width="26" height="102" rx="13"/><rect x="290" y="238" width="26" height="78" rx="13"/></g></svg>`;

export const appIconUrl = `data:image/svg+xml,${encodeURIComponent(ICON_SVG)}`;

function setLink(rel: string, href: string, attributes: Record<string, string> = {}) {
  let link = document.head.querySelector<HTMLLinkElement>(`link[rel="${rel}"]`);
  if (!link) {
    link = document.createElement('link');
    link.rel = rel;
    document.head.appendChild(link);
  }
  link.href = href;
  Object.entries(attributes).forEach(([key, value]) => link.setAttribute(key, value));
}

/** The installable shell: /manifest.webmanifest is static, /sw.js keeps the app usable offline. */
export function configureAppShell() {
  setLink('icon', appIconUrl, { type: 'image/svg+xml', sizes: 'any' });
  setLink('apple-touch-icon', '/apple-touch-icon.png', { sizes: '180x180' });

  if (!('serviceWorker' in navigator)) return;
  const register = () => {
    void navigator.serviceWorker.register('/sw.js').catch((error) => {
      console.warn('[app shell] Offline support is unavailable:', error);
    });
  };
  if (document.readyState === 'complete') register();
  else window.addEventListener('load', register, { once: true });
}

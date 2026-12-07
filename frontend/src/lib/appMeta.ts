// Frontend build/authorship metadata. Values are injected at build time by Vite
// (see vite.config.ts `define`), falling back to sensible defaults so a dev server
// still shows something. The backend's own build block comes from /health.
export const APP_META = {
  name: "Festimo Assistant",
  basedOn: "rag-chatbot",
  author: "Jay Pokale",
  website: "https://jaypokale.me",
  copyright: "© Jay Pokale",
  frontendVersion: (import.meta.env.VITE_APP_VERSION as string) || "0.1.0",
  buildDate: (import.meta.env.VITE_BUILD_DATE as string) || "dev",
  commit: (import.meta.env.VITE_GIT_COMMIT as string) || "dev",
};

// Transparent attribution in the browser console, just a credit.
export function logAttribution(): void {
  const m = APP_META;
  // eslint-disable-next-line no-console
  console.info(
    `%c${m.name}%c  built on ${m.basedOn} · ${m.copyright} · ${m.website}\nv${m.frontendVersion} · build ${m.buildDate} (${m.commit})`,
    "font-weight:bold",
    "font-weight:normal;color:#888",
  );
}

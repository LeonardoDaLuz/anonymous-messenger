// Temas de cor (CSS): o padrão é "sonic" (azul Mega Drive); "sandopolis" usa os tons de areia da Sandopolis Zone;
// "dbz-capsule" usa as cores da Capsule Corporation de Dragon Ball Z (azul-marinho, ciano da Bulma, vermelho-cápsula e amarelo).
// Cada tema só redefine as variáveis --md-* em styles.css (:root[data-theme='...']). A escolha fica neste navegador.
export const THEMES = [
  { id: 'sonic', name: 'Sonic', color: '#000000' },
  { id: 'sandopolis', name: 'Sandopolis', color: '#1c0f05' },
  { id: 'dbz-capsule', name: 'DBZ Capsule Corporation', color: '#08131d' },
];
const KEY = 'am:theme';
export const getTheme = () => {
  try { const t = localStorage.getItem(KEY); return THEMES.some((x) => x.id === t) ? t : 'sonic'; } catch { return 'sonic'; }
};
export function applyTheme(id) {
  const theme = THEMES.find((t) => t.id === id) ?? THEMES[0];
  document.documentElement.dataset.theme = theme.id;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme.color); // barra do navegador no celular
  return theme.id;
}
export function setTheme(id) {
  const t = applyTheme(id);
  try { localStorage.setItem(KEY, t); } catch {}
  return t;
}

// The API reference starts in the docs site's theme: dark unless the visitor
// picked light there. TypeDoc's own Settings menu still changes it afterwards.
(() => {
  try {
    if (localStorage.getItem('tsd-theme')) return;
    const theme = localStorage.getItem('billie-coop-theme') === 'light' ? 'light' : 'dark';
    localStorage.setItem('tsd-theme', theme);
    document.documentElement.dataset.theme = theme;
    const select = document.getElementById('tsd-theme');
    if (select) select.value = theme;
  } catch {
    // Storage can be unavailable; TypeDoc then follows the system theme.
  }
})();

(() => {
  // TypeDoc emits the same relative link on the index and nested API pages.
  for (const link of document.querySelectorAll(
    '#tsd-toolbar-links a[href="../"], #tsd-sidebar-links a[href="../"]',
  )) {
    link.href = document.documentElement.dataset.base + '../#getting-started';
  }

  // Seed TypeDoc's Settings with the site theme on the first visit.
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

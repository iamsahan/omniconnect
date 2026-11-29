// Applies the saved theme before first paint to avoid a flash (external file because CSP blocks inline scripts).
try {
  var theme = localStorage.getItem('oc-theme');
  if (theme === 'light' || theme === 'dark') document.documentElement.setAttribute('data-theme', theme);
} catch (e) {}

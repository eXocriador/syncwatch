// Before the first paint, so a chosen theme never flashes the other one. Same key as src/theme.tsx.
try {
  var t = localStorage.getItem('syncwatch-theme');
  if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t;
} catch {
  // Storage blocked (private mode, policy): the system theme stays.
}

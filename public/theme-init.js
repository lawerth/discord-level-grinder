(function () {
    var saved = 'dark';
    try {
        saved = localStorage.getItem('dlg_theme') || 'dark';
    } catch (e) { }
    var resolved = saved === 'system'
        ? (window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark')
        : (saved === 'light' ? 'light' : 'dark');
    var root = document.documentElement;
    root.classList.remove('dark-theme', 'light-theme');
    root.classList.add(resolved + '-theme');
    root.dataset.themePref = saved;
})();

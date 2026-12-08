// Pre-paint theme boot: runs as a blocking classic script (CSP: 'self') so the
// very first frame already matches the persisted theme: no white flash in
// dark mode, no opaque flash when window transparency is enabled, and no
// default palette before the user's own.
//
// The stylesheet carries the default theme's colour roles for both schemes
// (src/lib/design/tokens.css); this script selects the scheme and lays the
// roles cached by applyThemeToDOM over them. The bundle writes the full theme
// again right after mount.
(function () {
  // md.sys.color.surface of the default theme; boot-theme.test.ts keeps these
  // equal to the token table.
  var DEFAULT_SURFACE = { dark: "#120b1a", light: "#fff7ff" };
  try {
    var cfg = JSON.parse(localStorage.getItem("landrop-theme") || "{}");
    var boot = JSON.parse(localStorage.getItem("landrop-theme-boot") || "{}");
    var isDark = cfg.isDark !== false; // app default is dark
    var scheme = isDark ? "dark" : "light";
    var root = document.documentElement;
    root.setAttribute("data-theme", scheme);
    root.style.colorScheme = scheme;

    var vars = boot.vars || {};
    if (!boot.vars && boot.surface) {
      // Cache written by a version that stored only the surface pair.
      vars = {
        "--md-sys-color-surface": boot.surface,
        "--md-sys-color-on-surface": boot.onSurface,
      };
    }
    for (var name in vars) {
      if (name.indexOf("--") === 0 && typeof vars[name] === "string") {
        root.style.setProperty(name, vars[name]);
      }
    }

    // Written by applyTransparencyToDOM, which also takes the attribute away
    // again. A build that still switches transparency elsewhere leaves no
    // such record and gets only the root background, as before.
    var transparent = localStorage.getItem("landrop-theme-transparent") === "1";
    if (transparent && isDark) root.setAttribute("data-transparent", "");
    if ((transparent || cfg.mica) && isDark) {
      root.style.background = "transparent";
    } else {
      // Follows the role, so a later theme change needs no second write here.
      root.style.background = "var(--md-sys-color-surface, " + DEFAULT_SURFACE[scheme] + ")";
    }
  } catch (e) {
    // First run or blocked storage: the stylesheet's defaults apply.
  }
})();

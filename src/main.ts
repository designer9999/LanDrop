import "./app.css";
import App from "./App.svelte";
import { mount } from "svelte";

const target = document.getElementById("app")!;
const params = new URLSearchParams(window.location.search);

// Two development-only pages. Each condition is false in a production build,
// which therefore leaves the page and everything only it imports out.
//   ?gallery  the design-system gallery: every primitive on its own
//   ?demo     the app on a made-up backend with seeded conversations. Also in a
//             `vite build --mode demo`, the optimised build whose clicks
//             scripts/perf/Measure-ViewSpeed.mjs times
const withDemo = import.meta.env.DEV || import.meta.env.MODE === "demo";
if (import.meta.env.DEV && params.has("gallery")) {
  void import("./dev/Gallery.svelte").then(({ default: Gallery }) => mount(Gallery, { target }));
} else if (withDemo && params.has("demo")) {
  void import("./dev/demo/start").then(({ startDemo }) => startDemo(target));
} else {
  mount(App, { target });
}

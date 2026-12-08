import "./app.css";
import App from "./App.svelte";
import { mount } from "svelte";

const target = document.getElementById("app")!;

// The design-system gallery: development only, at `?gallery`. The condition
// is false in a production build, which therefore leaves the gallery out.
if (import.meta.env.DEV && new URLSearchParams(window.location.search).has("gallery")) {
  // Tells the stylesheet this is the primitives on their own, so the
  // reduced-motion behaviour shown is theirs and not the app's legacy rule.
  document.documentElement.setAttribute("data-design-preview", "");
  void import("./dev/Gallery.svelte").then(({ default: Gallery }) => mount(Gallery, { target }));
} else {
  mount(App, { target });
}

import { describe, expect, it } from "vitest";
import { inertChildren } from "./overlay-stack";

interface Child {
  name: string;
  floating?: boolean;
}

const app: Child = { name: "app" };
const drawer: Child = { name: "drawer" };
const dialog: Child = { name: "dialog" };
const menu: Child = { name: "menu", floating: true };
const snackbar: Child = { name: "snackbar", floating: true };
const body = [app, drawer, dialog, menu, snackbar];
const isFloating = (child: Child) => child.floating === true;

describe("inertChildren", () => {
  it("leaves the page alone while no modal layer is open", () => {
    expect(inertChildren(body, undefined, isFloating).size).toBe(0);
  });

  it("blocks the page and every layer under the top one", () => {
    expect(inertChildren(body, dialog, isFloating)).toEqual(new Set([app, drawer]));
  });

  it("keeps menus and snackbars usable above a modal layer", () => {
    const blocked = inertChildren(body, dialog, isFloating);
    expect(blocked.has(menu)).toBe(false);
    expect(blocked.has(snackbar)).toBe(false);
  });

  it("frees a layer again once the one above it has closed", () => {
    expect(inertChildren(body, drawer, isFloating)).toEqual(new Set([app, dialog]));
  });
});

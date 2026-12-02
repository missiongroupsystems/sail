/**
 * What a downstream build gives the guest app: its `guest` module (SAIL_EXTENSIONS, next.config.ts), whose default export
 * is `GuestExtensions`. Only this module reaches the guest app, never the web app's `index` or `pages`, so nothing else
 * of the extension can be bundled into customers' phones. It imports nothing that renders: a name and a URL.
 */
export type GuestExtensions = {
  /**
   * The brand in place of Sail's: `icon` is the URL of the browser-tab and home-screen icon (an absolute URL, or an image
   * imported here, `icon: icon.src`); without one the icon is the name's initial, as in the web app, never Sail's sail.
   */
  brand?: { name: string; icon?: string };
};

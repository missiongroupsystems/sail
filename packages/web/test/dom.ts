import { GlobalRegistrator } from "@happy-dom/global-registrator";

/**
 * A real DOM (happy-dom) for the tests that render with react-dom and look at what the page does: where the focus
 * went, what was scrolled. Import it first, before React. The test runner gives each file its own process.
 */
GlobalRegistrator.register({ url: "http://localhost/" });
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

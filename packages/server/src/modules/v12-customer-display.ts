import { registerRoutes } from "../app.js";
import { customerScreenRoutes } from "../routes/customer-screen.js";

/** Customer display: a screen facing the customer that shows the order open on a POS station. */
registerRoutes(customerScreenRoutes);

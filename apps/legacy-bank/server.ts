import "dotenv/config";
import express from "express";
import session from "express-session";
import path from "path";
import { fileURLToPath } from "url";
import router from "./routes/index.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.PORT || 3000;

app.set("view engine", "ejs");
app.set("views", path.join(__dirname, "views"));

app.use(express.urlencoded({ extended: true }));
app.use(express.json());

app.use(
  session({
    secret: "fnb-core-banking-secret-2009",
    resave: false,
    saveUninitialized: true,
    cookie: { secure: false, maxAge: 30 * 60 * 1000 },
  })
);

// EJS layout support — render view into layout
const originalRender = app.render.bind(app);
app.use((req, res, next) => {
  const originalResRender = res.render.bind(res);
  (res as any).render = (view: string, locals?: Record<string, unknown>, callback?: (err: Error, html: string) => void) => {
    if (view === "layout" || view === "servicing-inner") {
      return originalResRender(view, locals, callback);
    }
    originalResRender(view, locals, (err: Error | null, html: string) => {
      if (err) return next(err);
      originalResRender("layout", {
        ...(locals || {}),
        body: html,
        currentUser: (req.session as any)?.user || "GUEST",
        sessionId: (req.session as any)?.sessionId || req.session.id || "NO-SESSION",
        title: (locals as any)?.title || "FNB Core Banking",
      });
    });
  };
  next();
});

app.use(router);

app.listen(PORT, () => {
  console.log(`LegacyBank running at http://localhost:${PORT}`);
  console.log(`  Login: admin / admin123`);
});

export default app;

import express from "express";
import { members } from "../data/members.js";

const router = express.Router();

const renderPage = (res: express.Response, view: string, locals: Record<string, unknown>, sessionId: string, currentUser: string) => {
  res.render("layout", {
    body: null,
    title: locals.title || "FNB Core Banking",
    sessionId,
    currentUser,
    ...locals,
    view,
  });
};

// Helper: render layout with embedded content
const render = (res: express.Response, view: string, data: Record<string, unknown>, req: express.Request) => {
  const session = (req as any).session || {};
  const currentUser = session.user || "GUEST";
  const sessionId = session.sessionId || session.id || "NO-SESSION";
  res.render(view, { currentUser, sessionId, ...data });
};

// Auth middleware
const requireAuth = (req: express.Request, res: express.Response, next: express.NextFunction) => {
  const session = (req as any).session || {};
  if (!session.user) {
    return res.redirect("/login");
  }
  next();
};

// GET /login
router.get("/login", (req, res) => {
  render(res, "login", { error: null, username: "" }, req);
});

// POST /login
router.post("/login", (req, res) => {
  const { username, password } = req.body as { username: string; password: string };
  const validUser = process.env.BANK_USERNAME || "admin";
  const validPass = process.env.BANK_PASSWORD || "admin123";

  if (username === validUser && password === validPass) {
    (req as any).session.user = username;
    (req as any).session.sessionId = `SID-${Date.now()}`;
    return res.redirect("/members");
  }
  render(res, "login", { error: "Invalid credentials. Please try again.", username }, req);
});

// GET /logout
router.get("/logout", (req, res) => {
  (req as any).session = {};
  res.redirect("/login");
});

// GET / -> redirect to members
router.get("/", requireAuth, (req, res) => res.redirect("/members"));

// GET /members
router.get("/members", requireAuth, (req, res) => {
  const query = ((req.query.q as string) || "").trim();
  let results: typeof members[string][] = [];

  if (query) {
    const m = members[query];
    if (m) results = [m];
  }

  render(res, "members", { query, results, title: "Member Search" }, req);
});

// GET /members/:id
router.get("/members/:id", requireAuth, (req, res) => {
  const member = members[req.params.id];
  if (!member) {
    return res.status(404).render("members", {
      query: req.params.id,
      results: [],
      title: "Member Search",
      currentUser: ((req as any).session || {}).user || "GUEST",
      sessionId: ((req as any).session || {}).id || "NO-SESSION",
    });
  }
  render(res, "member-detail", { member, title: `Member ${member.id}` }, req);
});

// GET /accounts/:id
router.get("/accounts/:id", requireAuth, (req, res) => {
  const memberId = (req.query.member as string) || "";
  const member = members[memberId];
  const account = member?.accounts.find((a) => a.id === req.params.id);

  if (!account || !member) {
    return res.status(404).send("Account not found.");
  }

  render(res, "account-detail", {
    account,
    memberId,
    loading: false,
    confirmDialog: false,
    title: `Account ${account.id}`,
  }, req);
});

// POST /accounts/:id/open-servicing  -> show confirmation dialog
router.post("/accounts/:id/open-servicing", requireAuth, (req, res) => {
  const memberId = (req.body.member as string) || "";
  const member = members[memberId];
  const account = member?.accounts.find((a) => a.id === req.params.id);

  if (!account || !member) return res.status(404).send("Account not found.");

  render(res, "account-detail", {
    account,
    memberId,
    loading: false,
    confirmDialog: true,
    title: `Account ${account.id}`,
  }, req);
});

// POST /accounts/:id/confirm -> proceed to servicing (or manager approval)
router.post("/accounts/:id/confirm", requireAuth, (req, res) => {
  const memberId = (req.body.member as string) || "";
  const action = req.body.action as string;

  if (action !== "confirm") return res.redirect(`/members/${memberId}`);

  const member = members[memberId];
  const account = member?.accounts.find((a) => a.id === req.params.id);
  if (!account || !member) return res.status(404).send("Account not found.");

  // Frozen accounts require manager approval — demonstrates MANAGER_APPROVAL_REQUIRED
  const requiresApproval = account.status === "FROZEN";

  render(res, "account-servicing", {
    account,
    memberId,
    managerApproval: requiresApproval,
    title: `Servicing — ${account.id}`,
  }, req);
});

// GET /accounts/:id/servicing-inner  (iframe content)
router.get("/accounts/:id/servicing-inner", requireAuth, (req, res) => {
  const memberId = (req.query.member as string) || "";
  const member = members[memberId];
  const account = member?.accounts.find((a) => a.id === req.params.id);
  if (!account) return res.status(404).send("Not found.");
  res.render("servicing-inner", { account, memberId });
});

// POST /accounts/:id/transaction — blocked by safety (risky action demo)
router.post("/accounts/:id/transaction", requireAuth, (req, res) => {
  const memberId = (req.body.member as string) || "";
  res.status(403).json({
    error: "POLICY_VIOLATION",
    message: "Transaction posting is blocked by the automation safety policy.",
  });
});

// Session timeout simulation endpoint
router.get("/session-expired", (req, res) => {
  (req as any).session = {};
  res.render("login", {
    error: "Session expired. Please log in again.",
    username: "",
    currentUser: "GUEST",
    sessionId: "EXPIRED",
  });
});

export default router;

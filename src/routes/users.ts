import { Router } from "express";
import { z } from "zod";
import { usersCol } from "../lib/db.js";
import { publicUser } from "../lib/shape.js";
import { parse, profileSchema } from "../lib/validate.js";
import { verifyToken } from "../middleware/auth.js";
import { HttpError } from "../middleware/errors.js";

const router = Router();

// blocked users can still read /me, so the app can show them the blocked screen
router.get("/me", verifyToken, (req, res) => {
  res.json({ user: publicUser(req.user!.doc) });
});

router.patch("/me", verifyToken, async (req, res, next) => {
  try {
    if (req.user!.isBlocked) throw new HttpError(403, "Your account is blocked", "BLOCKED");
    // only these fields, so nobody can sneak in role or plan
    const data = parse(profileSchema, req.body);
    const set: Record<string, unknown> = { updatedAt: new Date() };
    if (data.name !== undefined) set.name = data.name;
    if (data.image !== undefined) set.image = data.image || null;
    if (data.businessName !== undefined && req.user!.role === "vendor") set.businessName = data.businessName;

    if (data.cover !== undefined) set.cover = data.cover;
    if (data.address !== undefined && req.user!.role === "customer") set.address = data.address;
    if (data.about !== undefined && req.user!.role === "vendor") set.about = data.about;

    const updated = await (await usersCol()).findOneAndUpdate(
      { _id: req.user!._id },
      { $set: set },
      { returnDocument: "after" },
    );
    res.json({ user: publicUser(updated!) });
  } catch (err) {
    next(err);
  }
});

// google sign ups dont pick a role on the form, they pick it once on /welcome
router.post("/me/role", verifyToken, async (req, res, next) => {
  try {
    const { role } = parse(z.object({ role: z.enum(["vendor", "customer"]) }), req.body);
    const me = req.user!.doc;
    if (me.roleLocked || me.role === "admin") {
      throw new HttpError(403, "Your role is already set");
    }
    const updated = await (await usersCol()).findOneAndUpdate(
      { _id: me._id },
      { $set: { role, roleLocked: true, updatedAt: new Date() } },
      { returnDocument: "after" },
    );
    res.json({ user: publicUser(updated!) });
  } catch (err) {
    next(err);
  }
});

export default router;

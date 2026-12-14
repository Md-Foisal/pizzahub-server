import { Router } from "express";
import { ordersCol } from "../lib/db.js";
import { verifyCustomer } from "../middleware/auth.js";

const router = Router();
router.use(...verifyCustomer);

router.get("/stats", async (req, res, next) => {
  try {
    const me = req.user!;
    const orders = await ordersCol();
    const since = new Date(Date.now() - 6 * 24 * 60 * 60 * 1000);
    since.setHours(0, 0, 0, 0);

    const [byStatus, last7] = await Promise.all([
      orders.aggregate<{ _id: string; count: number }>([
        { $match: { customerId: me._id } },
        { $group: { _id: "$status", count: { $sum: 1 } } },
      ]).toArray(),
      orders.aggregate<{ _id: string; count: number }>([
        { $match: { customerId: me._id, createdAt: { $gte: since } } },
        { $group: { _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } }, count: { $sum: 1 } } },
      ]).toArray(),
    ]);

    const count = (s: string) => byStatus.find((x) => x._id === s)?.count ?? 0;
    const ordersLast7Days = Array.from({ length: 7 }, (_, i) => {
      const d = new Date(since.getTime() + i * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      return { date: d, count: last7.find((x) => x._id === d)?.count ?? 0 };
    });

    res.json({
      total: byStatus.reduce((sum, x) => sum + x.count, 0),
      pending: count("pending"),
      accepted: count("accepted"),
      rejected: count("rejected"),
      cancelled: count("cancelled"),
      ordersLast7Days,
    });
  } catch (err) {
    next(err);
  }
});

export default router;

import { SignJWT, generateKeyPair } from "jose";
import { MongoMemoryServer } from "mongodb-memory-server";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createApp } from "../app.js";
import { getAuth, initAuth } from "../config/auth.js";
import { connectDatabase, disconnectDatabase } from "../config/database.js";
import { env } from "../config/env.js";
import {
  aiService,
  classifyGeminiError,
  GEMINI_QUOTA_FALLBACK_MESSAGE,
} from "../modules/ai/ai.service.js";
import { BookingModel } from "../modules/bookings/booking.model.js";
import { ManagerProfileModel } from "../modules/managers/manager.model.js";
import { NotificationModel } from "../modules/notifications/notification.model.js";
import { bootstrapAdmin } from "../services/adminBootstrap.js";
import { clearJwksCache } from "../services/jwtVerifier.js";

let mongoServer: MongoMemoryServer;
let app: ReturnType<typeof createApp>;

interface SessionAgent {
  cookie: string;
  jwt: string;
  userId: string;
}

async function signUpAndGetToken(
  name: string,
  email: string,
  password: string,
  extraBody: Record<string, unknown> = {}
): Promise<SessionAgent> {
  const signupRes = await request(app)
    .post("/api/auth/sign-up/email")
    .send({ name, email, password, ...extraBody });

  expect(signupRes.status).toBe(200);
  const cookies = signupRes.headers["set-cookie"] as string[] | undefined;
  const cookie = cookies ? cookies.map((c) => c.split(";")[0]).join("; ") : "";
  expect(cookie.length).toBeGreaterThan(0);

  const tokenRes = await request(app)
    .get("/api/auth/token")
    .set("Cookie", cookie);

  expect(tokenRes.status).toBe(200);
  expect(tokenRes.body.token).toBeTruthy();

  return {
    cookie,
    jwt: tokenRes.body.token as string,
    userId: signupRes.body.user.id as string,
  };
}

async function signInAndGetToken(
  email: string,
  password: string
): Promise<SessionAgent> {
  const loginRes = await request(app)
    .post("/api/auth/sign-in/email")
    .send({ email, password });

  expect(loginRes.status).toBe(200);
  const cookies = loginRes.headers["set-cookie"] as string[] | undefined;
  const cookie = cookies ? cookies.map((c) => c.split(";")[0]).join("; ") : "";

  const tokenRes = await request(app)
    .get("/api/auth/token")
    .set("Cookie", cookie);

  expect(tokenRes.status).toBe(200);
  return {
    cookie,
    jwt: tokenRes.body.token as string,
    userId: loginRes.body.user.id as string,
  };
}

describe("CaterPro Full-Stack API Integration Tests", () => {
  let adminAgent: SessionAgent;
  let customer1: SessionAgent;
  let customer2: SessionAgent;
  let manager1: SessionAgent;
  let manager2: SessionAgent;
  let categoryWeddingId: string;
  let categoryCorporateId: string;
  let package1Id: string;
  let package2Id: string;
  let booking1Id: string;
  let cancellableBookingId: string;

  beforeAll(async () => {
    mongoServer = await MongoMemoryServer.create();
    const uri = mongoServer.getUri();
    const { client, db } = await connectDatabase(uri);
    initAuth(db, client);
    clearJwksCache();

    // Configure admin bootstrap env dynamically for test run
    (env as { ADMIN_EMAIL: string }).ADMIN_EMAIL = "admin@caterpro.test";
    (env as { ADMIN_PASSWORD: string }).ADMIN_PASSWORD = "AdminPassword!123";
    (env as { SSL_STORE_ID: string }).SSL_STORE_ID = "testbox_store";
    (env as { SSL_STORE_PASSWORD: string }).SSL_STORE_PASSWORD = "testbox_pass";

    await bootstrapAdmin();
    app = createApp();

    adminAgent = await signInAndGetToken(
      "admin@caterpro.test",
      "AdminPassword!123"
    );
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await disconnectDatabase();
    if (mongoServer) {
      await mongoServer.stop();
    }
  });

  describe("1. Authentication, Better Auth JWT & RBAC Security", () => {
    it("registers customer with forced customer role even when role escalation is attempted", async () => {
      customer1 = await signUpAndGetToken(
        "Ayesha Rahman",
        "ayesha@caterpro.test",
        "StrongPass!123",
        { role: "admin", phone: "+8801711111111" }
      );

      const meRes = await request(app)
        .get("/api/users/me")
        .set("Authorization", `Bearer ${customer1.jwt}`);

      expect(meRes.status).toBe(200);
      expect(meRes.body.data.user.role).toBe("customer");
      expect(meRes.body.data.user.accountStatus).toBe("Active");

      const cookieMeRes = await request(app)
        .get("/api/users/me")
        .set("Cookie", customer1.cookie);
      expect(cookieMeRes.status).toBe(200);
      expect(cookieMeRes.body.data.user.id).toBe(customer1.userId);
    });

    it("rejects duplicate email registration", async () => {
      const dupRes = await request(app)
        .post("/api/auth/sign-up/email")
        .send({
          name: "Duplicate User",
          email: "ayesha@caterpro.test",
          password: "StrongPass!123",
        });

      expect(dupRes.status).toBeGreaterThanOrEqual(400);
    });

    it("rejects unauthenticated requests, forged JWTs, alg:none JWTs, and expired JWTs", async () => {
      // Missing token
      const noToken = await request(app).get("/api/users/me");
      expect(noToken.status).toBe(401);

      // Tampered payload/signature
      const parts = customer1.jwt.split(".");
      const tampered = `${parts[0]}.${parts[1]}.tamperedSignature`;
      const badSig = await request(app)
        .get("/api/users/me")
        .set("Authorization", `Bearer ${tampered}`);
      expect(badSig.status).toBe(401);

      // Token signed with an untrusted key
      const { privateKey } = await generateKeyPair("EdDSA");
      const rogueJwt = await new SignJWT({ id: customer1.userId, role: "admin" })
        .setProtectedHeader({ alg: "EdDSA", kid: "rogue-kid" })
        .setSubject(customer1.userId)
        .setIssuer(env.BETTER_AUTH_URL)
        .setAudience(env.BETTER_AUTH_URL)
        .setExpirationTime("10m")
        .sign(privateKey);

      const rogueRes = await request(app)
        .get("/api/users/me")
        .set("Authorization", `Bearer ${rogueJwt}`);
      expect(rogueRes.status).toBe(401);

      // Alg none token
      const unsignedHeader = Buffer.from(
        JSON.stringify({ alg: "none", typ: "JWT" })
      ).toString("base64url");
      const unsignedPayload = Buffer.from(
        JSON.stringify({ sub: customer1.userId, role: "admin" })
      ).toString("base64url");
      const noneRes = await request(app)
        .get("/api/users/me")
        .set("Authorization", `Bearer ${unsignedHeader}.${unsignedPayload}.`);
      expect(noneRes.status).toBe(401);

      // Expired JWT signed by Better Auth itself
      const expiredTokenRes = await getAuth().api.signJWT({
        body: {
          payload: {
            sub: customer1.userId,
            id: customer1.userId,
            role: "customer",
            exp: Math.floor(Date.now() / 1000) - 120,
          },
        },
      });
      const expiredRes = await request(app)
        .get("/api/users/me")
        .set("Authorization", `Bearer ${expiredTokenRes.token}`);
      expect(expiredRes.status).toBe(401);
      expect(expiredRes.body.message).toMatch(/expired/i);
    });

    it("blocks customer from admin and manager endpoints and supports logout/session lifecycle", async () => {
      customer2 = await signUpAndGetToken(
        "Rafiq Hasan",
        "rafiq@caterpro.test",
        "StrongPass!123"
      );

      const adminCheck = await request(app)
        .get("/api/users")
        .set("Authorization", `Bearer ${customer1.jwt}`);
      expect(adminCheck.status).toBe(403);

      const mgrCheck = await request(app)
        .get("/api/packages/manager/my-packages")
        .set("Authorization", `Bearer ${customer1.jwt}`);
      expect(mgrCheck.status).toBe(403);

      // Logout clears session cookie
      const logoutRes = await request(app)
        .post("/api/auth/sign-out")
        .set("Cookie", customer2.cookie);
      expect(logoutRes.status).toBe(200);

      const sessionAfterLogout = await request(app)
        .get("/api/auth/get-session")
        .set("Cookie", customer2.cookie);
      expect(sessionAfterLogout.body).toBeNull();

      // Re-login works
      customer2 = await signInAndGetToken(
        "rafiq@caterpro.test",
        "StrongPass!123"
      );
    });
  });

  describe("2. Manager Onboarding, Categories & Packages Discovery", () => {
    it("requires admin approval before manager can access manager dashboard APIs", async () => {
      manager1 = await signUpAndGetToken(
        "Chef Karim",
        "karim@caterpro.test",
        "StrongPass!123"
      );
      manager2 = await signUpAndGetToken(
        "Chef Salma",
        "salma@caterpro.test",
        "StrongPass!123"
      );

      const applyRes1 = await request(app)
        .post("/api/managers/apply")
        .set("Authorization", `Bearer ${manager1.jwt}`)
        .send({
          businessName: "Karim Royal Kitchen",
          businessDescription:
            "Heritage Dhaka wedding catering with live kacchi & Mughlai grill.",
          contactNumber: "+8801722222222",
          address: "Gulshan 1, Dhaka",
          businessImage: "/images/catering/royal-wedding.jpg",
        });
      expect(applyRes1.status).toBe(201);
      const profile1Id = applyRes1.body.data._id as string;

      // Before approval -> 403
      const beforeApprove = await request(app)
        .get("/api/packages/manager/my-packages")
        .set("Authorization", `Bearer ${manager1.jwt}`);
      expect(beforeApprove.status).toBe(403);

      const applyRes2 = await request(app)
        .post("/api/managers/apply")
        .set("Authorization", `Bearer ${manager2.jwt}`)
        .send({
          businessName: "Salma Corporate Dining",
          businessDescription:
            "Executive corporate buffets and gourmet lunch boxes across Dhaka.",
          contactNumber: "+8801733333333",
          address: "Banani, Dhaka",
          businessImage: "/images/catering/corporate-buffet.jpg",
        });
      const profile2Id = applyRes2.body.data._id as string;

      // Admin approves both managers
      const approve1 = await request(app)
        .patch(`/api/managers/${profile1Id}/approval`)
        .set("Authorization", `Bearer ${adminAgent.jwt}`)
        .send({ approvalStatus: "Approved" });
      expect(approve1.status).toBe(200);

      const approve2 = await request(app)
        .patch(`/api/managers/${profile2Id}/approval`)
        .set("Authorization", `Bearer ${adminAgent.jwt}`)
        .send({ approvalStatus: "Approved" });
      expect(approve2.status).toBe(200);

      // Manager cannot access admin endpoints
      const mgrAdminCheck = await request(app)
        .get("/api/analytics/admin")
        .set("Authorization", `Bearer ${manager1.jwt}`);
      expect(mgrAdminCheck.status).toBe(403);
    });

    it("supports Admin Category CRUD and Manager Package CRUD with ownership checks", async () => {
      const cat1 = await request(app)
        .post("/api/categories")
        .set("Authorization", `Bearer ${adminAgent.jwt}`)
        .send({
          name: "Royal Weddings",
          description: "Grand wedding receptions and Walima feasts.",
          image: "/images/catering/royal-wedding.jpg",
        });
      expect(cat1.status).toBe(201);
      categoryWeddingId = cat1.body.data._id as string;

      const cat2 = await request(app)
        .post("/api/categories")
        .set("Authorization", `Bearer ${adminAgent.jwt}`)
        .send({
          name: "Corporate Events",
          description: "Conference and executive boardroom buffets.",
          image: "/images/catering/corporate-buffet.jpg",
        });
      expect(cat2.status).toBe(201);
      categoryCorporateId = cat2.body.data._id as string;

      const deactivateCat = await request(app)
        .patch(`/api/categories/${categoryWeddingId}`)
        .set("Authorization", `Bearer ${adminAgent.jwt}`)
        .send({ activeStatus: false });
      expect(deactivateCat.status).toBe(200);

      const cookieAdminCategories = await request(app)
        .get("/api/categories?includeInactive=true")
        .set("Cookie", adminAgent.cookie);
      expect(cookieAdminCategories.status).toBe(200);
      expect(
        cookieAdminCategories.body.data.some(
          (category: { _id: string }) =>
            category._id === categoryWeddingId
        )
      ).toBe(true);

      const reactivateCat = await request(app)
        .patch(`/api/categories/${categoryWeddingId}`)
        .set("Authorization", `Bearer ${adminAgent.jwt}`)
        .send({ activeStatus: true });
      expect(reactivateCat.status).toBe(200);

      const pkg1Res = await request(app)
        .post("/api/packages")
        .set("Authorization", `Bearer ${manager1.jwt}`)
        .send({
          packageName: "Royal Wedding Kacchi Feast",
          description:
            "Authentic basmati mutton kacchi, whole chicken roast, borhani, and jorda.",
          category: categoryWeddingId,
          packageImages: ["/images/catering/royal-wedding.jpg"],
          pricePerPerson: 850,
          minimumGuests: 100,
          includedMenuItems: [
            {
              name: "Mutton Kacchi Biryani",
              image: "/images/catering/royal-wedding.jpg",
              description: "Saffron basmati kacchi cooked in traditional deg.",
              foodCategory: "Main Course",
            },
          ],
        });
      expect(pkg1Res.status).toBe(201);
      package1Id = pkg1Res.body.data._id as string;

      const pkg2Res = await request(app)
        .post("/api/packages")
        .set("Authorization", `Bearer ${manager2.jwt}`)
        .send({
          packageName: "Executive Corporate Lunch",
          description:
            "Curated multi-cuisine buffet with herb polao, grilled chicken, and custard.",
          category: categoryCorporateId,
          packageImages: ["/images/catering/corporate-buffet.jpg"],
          pricePerPerson: 450,
          minimumGuests: 25,
          includedMenuItems: [
            {
              name: "Herb Chicken & Polao",
              image: "/images/catering/corporate-buffet.jpg",
              description: "Tender grilled chicken with aromatic kalijeera polao.",
              foodCategory: "Main Course",
            },
          ],
        });
      expect(pkg2Res.status).toBe(201);
      package2Id = pkg2Res.body.data._id as string;

      // Manager2 cannot edit or delete Manager1's package
      const hijackEdit = await request(app)
        .patch(`/api/packages/${package1Id}`)
        .set("Authorization", `Bearer ${manager2.jwt}`)
        .send({ pricePerPerson: 100 });
      expect(hijackEdit.status).toBe(403);

      const hijackDelete = await request(app)
        .delete(`/api/packages/${package1Id}`)
        .set("Authorization", `Bearer ${manager2.jwt}`);
      expect(hijackDelete.status).toBe(403);

      // Public search, category filter, price filter, sorting, pagination
      const searchRes = await request(app).get(
        `/api/packages?search=wedding&category=${categoryWeddingId}&minPrice=500&maxPrice=1000&sort=price_asc&page=1&limit=9`
      );
      expect(searchRes.status).toBe(200);
      expect(searchRes.body.data).toHaveLength(1);
      expect(searchRes.body.data[0]._id).toBe(package1Id);
      expect(searchRes.body.meta.total).toBe(1);

      const sortDescRes = await request(app).get(
        "/api/packages?sort=price_desc&page=1&limit=10"
      );
      expect(sortDescRes.status).toBe(200);
      expect(sortDescRes.body.data[0].pricePerPerson).toBe(850);
      expect(sortDescRes.body.data[1].pricePerPerson).toBe(450);

      const adminListRes = await request(app)
        .get("/api/packages/admin/all?publishedStatus=all&limit=50")
        .set("Authorization", `Bearer ${adminAgent.jwt}`);
      expect(adminListRes.status).toBe(200);
      expect(adminListRes.body.meta.limit).toBe(50);
    });
  });

  describe("3. Booking Workflow, Server Price Snapshot & Ownership", () => {
    const futureDate = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
    const pastDate = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();

    it("rejects invalid guest count, past dates, and wrong package IDs", async () => {
      const belowMin = await request(app)
        .post("/api/bookings")
        .set("Authorization", `Bearer ${customer1.jwt}`)
        .send({
          packageId: package1Id,
          eventType: "Wedding",
          eventDate: futureDate,
          eventLocation: "Bashundhara Convention Hall, Dhaka",
          guestCount: 20, // min is 100
        });
      expect(belowMin.status).toBe(400);

      const pastRes = await request(app)
        .post("/api/bookings")
        .set("Authorization", `Bearer ${customer1.jwt}`)
        .send({
          packageId: package1Id,
          eventType: "Wedding",
          eventDate: pastDate,
          eventLocation: "Dhaka",
          guestCount: 120,
        });
      expect(pastRes.status).toBe(400);

      const badPkg = await request(app)
        .post("/api/bookings")
        .set("Authorization", `Bearer ${customer1.jwt}`)
        .send({
          packageId: "000000000000000000000000",
          eventType: "Wedding",
          eventDate: futureDate,
          eventLocation: "Dhaka",
          guestCount: 120,
        });
      expect(badPkg.status).toBe(404);
    });

    it("calculates authoritative booking total server-side ignoring tampered frontend totals", async () => {
      const res = await request(app)
        .post("/api/bookings")
        .set("Authorization", `Bearer ${customer1.jwt}`)
        .send({
          packageId: package1Id,
          eventType: "Walima",
          eventDate: futureDate,
          eventLocation: "Senamalancha Convention Center, Dhaka",
          guestCount: 120,
          specialInstructions: "Less oil in polao",
          totalBookingAmount: 100, // attempt tamper
          packagePriceSnapshot: 1, // attempt tamper
        });

      expect(res.status).toBe(201);
      booking1Id = res.body.data._id as string;
      expect(res.body.data.packagePriceSnapshot).toBe(850);
      expect(res.body.data.totalBookingAmount).toBe(850 * 120);
      expect(res.body.data.bookingStatus).toBe("Pending");
      expect(res.body.data.paymentStatus).toBe("Pending");

      // Customer2 cannot read or cancel Customer1's booking
      const otherRead = await request(app)
        .get(`/api/bookings/${booking1Id}`)
        .set("Authorization", `Bearer ${customer2.jwt}`);
      expect(otherRead.status).toBe(403);

      const otherCancel = await request(app)
        .patch(`/api/bookings/${booking1Id}/cancel`)
        .set("Authorization", `Bearer ${customer2.jwt}`);
      expect(otherCancel.status).toBe(403);
    });

    it("allows customer to cancel pending booking and prevents cancellation after confirmation", async () => {
      const cancelCreate = await request(app)
        .post("/api/bookings")
        .set("Authorization", `Bearer ${customer2.jwt}`)
        .send({
          packageId: package2Id,
          eventType: "Corporate Lunch",
          eventDate: futureDate,
          eventLocation: "Motijheel Tower, Dhaka",
          guestCount: 30,
        });
      expect(cancelCreate.status).toBe(201);
      cancellableBookingId = cancelCreate.body.data._id as string;

      const cancelRes = await request(app)
        .patch(`/api/bookings/${cancellableBookingId}/cancel`)
        .set("Authorization", `Bearer ${customer2.jwt}`);
      expect(cancelRes.status).toBe(200);
      expect(cancelRes.body.data.bookingStatus).toBe("Cancelled");

      // Manager cannot approve booking requests
      const managerDecision = await request(app)
        .patch(`/api/bookings/${booking1Id}/decision`)
        .set("Authorization", `Bearer ${manager1.jwt}`)
        .send({ decision: "Approved" });
      expect(managerDecision.status).toBe(403);

      // Admin approves booking1
      const acceptRes = await request(app)
        .patch(`/api/bookings/${booking1Id}/decision`)
        .set("Authorization", `Bearer ${adminAgent.jwt}`)
        .send({ decision: "Approved" });
      expect(acceptRes.status).toBe(200);
      expect(acceptRes.body.data.bookingStatus).toBe("Approved");
      expect(acceptRes.body.data.reviewedBy).toBe(adminAgent.userId);
      expect(acceptRes.body.data.reviewedAt).toBeTruthy();

      // Customer1 cannot cancel once confirmed
      const postConfirmCancel = await request(app)
        .patch(`/api/bookings/${booking1Id}/cancel`)
        .set("Authorization", `Bearer ${customer1.jwt}`);
      expect(postConfirmCancel.status).toBe(400);
    });

    it("allows administrator assignment, approval, rejection, and conflict protection", async () => {
      const createRes = await request(app)
        .post("/api/bookings")
        .set("Authorization", `Bearer ${customer2.jwt}`)
        .send({
          packageId: package1Id,
          eventType: "Admin Approved Reception",
          eventDate: futureDate,
          eventLocation: "Uttara Convention Center, Dhaka",
          guestCount: 120,
        });
      expect(createRes.status).toBe(201);

      const bookingId = createRes.body.data._id as string;
      const assignRes = await request(app)
        .patch(`/api/bookings/${bookingId}/assign-manager`)
        .set("Authorization", `Bearer ${adminAgent.jwt}`)
        .send({ managerId: manager2.userId });
      expect(assignRes.status).toBe(200);
      expect(assignRes.body.data.manager).toBe(manager2.userId);

      const wrongManagerRead = await request(app)
        .get(`/api/bookings/${bookingId}`)
        .set("Authorization", `Bearer ${manager1.jwt}`);
      expect(wrongManagerRead.status).toBe(403);

      const assignedManagerRead = await request(app)
        .get(`/api/bookings/${bookingId}`)
        .set("Authorization", `Bearer ${manager2.jwt}`);
      expect(assignedManagerRead.status).toBe(200);

      const approveRes = await request(app)
        .patch(`/api/bookings/${bookingId}/decision`)
        .set("Authorization", `Bearer ${adminAgent.jwt}`)
        .send({ decision: "Approved" });

      expect(approveRes.status).toBe(200);
      expect(approveRes.body.data.bookingStatus).toBe("Approved");
      expect(approveRes.body.data.statusHistory).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            status: "Approved",
            changedBy: adminAgent.userId,
            note: "Booking request approved by administrator",
          }),
        ])
      );

      const conflictCreate = await request(app)
        .post("/api/bookings")
        .set("Authorization", `Bearer ${customer1.jwt}`)
        .send({
          packageId: package2Id,
          eventType: "Conflicting Reception",
          eventDate: futureDate,
          eventLocation: "Banani Convention Center, Dhaka",
          guestCount: 30,
        });
      expect(conflictCreate.status).toBe(201);

      const conflictApprove = await request(app)
        .patch(`/api/bookings/${conflictCreate.body.data._id}/decision`)
        .set("Authorization", `Bearer ${adminAgent.jwt}`)
        .send({ decision: "Approved" });
      expect(conflictApprove.status).toBe(409);

      const rejectCreate = await request(app)
        .post("/api/bookings")
        .set("Authorization", `Bearer ${customer2.jwt}`)
        .send({
          packageId: package1Id,
          eventType: "Rejected Reception",
          eventDate: new Date(Date.now() + 9 * 24 * 60 * 60 * 1000).toISOString(),
          eventLocation: "Gulshan Convention Center, Dhaka",
          guestCount: 120,
        });
      expect(rejectCreate.status).toBe(201);

      const rejectRes = await request(app)
        .patch(`/api/bookings/${rejectCreate.body.data._id}/decision`)
        .set("Authorization", `Bearer ${adminAgent.jwt}`)
        .send({
          decision: "Rejected",
          rejectionReason: "Kitchen capacity is unavailable.",
        });
      expect(rejectRes.status).toBe(200);
      expect(rejectRes.body.data.bookingStatus).toBe("Rejected");
      expect(rejectRes.body.data.rejectionReason).toBe(
        "Kitchen capacity is unavailable."
      );
      expect(rejectRes.body.data.reviewedBy).toBe(adminAgent.userId);

      const customerAnalytics = await request(app)
        .get("/api/analytics/customer")
        .set("Authorization", `Bearer ${customer2.jwt}`);
      expect(customerAnalytics.status).toBe(200);
      expect(customerAnalytics.body.data.kpis.confirmedBookings).toBe(1);

      const managerAnalytics = await request(app)
        .get("/api/analytics/manager")
        .set("Authorization", `Bearer ${manager2.jwt}`);
      expect(managerAnalytics.status).toBe(200);
      expect(managerAnalytics.body.data.kpis.confirmedBookings).toBe(1);

      const cancelCreate = await request(app)
        .post("/api/bookings")
        .set("Authorization", `Bearer ${customer1.jwt}`)
        .send({
          packageId: package1Id,
          eventType: "Admin Cancelled Reception",
          eventDate: new Date(Date.now() + 10 * 24 * 60 * 60 * 1000).toISOString(),
          eventLocation: "Mirpur Convention Center, Dhaka",
          guestCount: 120,
        });
      expect(cancelCreate.status).toBe(201);

      const cancelApprove = await request(app)
        .patch(`/api/bookings/${cancelCreate.body.data._id}/decision`)
        .set("Authorization", `Bearer ${adminAgent.jwt}`)
        .send({ decision: "Approved" });
      expect(cancelApprove.status).toBe(200);

      const cancelApproved = await request(app)
        .patch(`/api/bookings/${cancelCreate.body.data._id}/admin-moderate`)
        .set("Authorization", `Bearer ${adminAgent.jwt}`)
        .send({
          action: "cancel_booking",
          adminNotes: "Event cancelled by administrator",
        });
      expect(cancelApproved.status).toBe(200);
      expect(cancelApproved.body.data.bookingStatus).toBe("Cancelled");
    });

    it("enforces valid event progress transitions and prevents premature payment", async () => {
      // Payment before Completed must fail
      const earlyPay = await request(app)
        .post("/api/payments/initiate")
        .set("Authorization", `Bearer ${customer1.jwt}`)
        .send({ bookingId: booking1Id });
      expect(earlyPay.status).toBe(400);

      // Skipping Confirmed -> Completed must fail
      const skipStep = await request(app)
        .patch(`/api/bookings/${booking1Id}/status`)
        .set("Authorization", `Bearer ${manager1.jwt}`)
        .send({ status: "Completed" });
      expect(skipStep.status).toBe(400);

      // Valid progression: Approved -> Preparation -> In Progress -> Completed
      for (const status of ["Preparation", "In Progress", "Completed"]) {
        const stepRes = await request(app)
          .patch(`/api/bookings/${booking1Id}/status`)
          .set("Authorization", `Bearer ${manager1.jwt}`)
          .send({ status });
        expect(stepRes.status).toBe(200);
        expect(stepRes.body.data.bookingStatus).toBe(status);
      }

      // Check notifications were generated for customer
      const notifRes = await request(app)
        .get("/api/notifications")
        .set("Authorization", `Bearer ${customer1.jwt}`);
      expect(notifRes.status).toBe(200);
      expect(notifRes.body.data.unreadCount).toBeGreaterThanOrEqual(4);
    });
  });

  describe("4. SSLCommerz Payment Verification, Security & Reviews", () => {
    let tranId = "";

    it("initiates SSLCommerz session for Completed booking with authoritative DB amount", async () => {
      const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            status: "SUCCESS",
            sessionkey: "MOCK_SESSION_KEY",
            GatewayPageURL: "https://sandbox.sslcommerz.com/gwprocess/v4/gw.php?Q=MOCK",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      );

      const paymentAttempts = await Promise.all([
        request(app)
          .post("/api/payments/initiate")
          .set("Authorization", `Bearer ${customer1.jwt}`)
          .send({ bookingId: booking1Id, totalAmount: 1 }), // tampered total ignored
        request(app)
          .post("/api/payments/initiate")
          .set("Authorization", `Bearer ${customer1.jwt}`)
          .send({ bookingId: booking1Id, totalAmount: 1 }),
      ]);
      const initRes = paymentAttempts.find((res) => res.status === 201);
      const duplicateInit = paymentAttempts.find((res) => res.status === 409);

      expect(initRes).toBeTruthy();
      expect(duplicateInit).toBeTruthy();
      expect(initRes!.status).toBe(201);
      expect(initRes!.body.data.amount).toBe(102000);
      tranId = initRes!.body.data.transactionId as string;
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });

    it("rejects forged payment callback with tampered amount and marks Paid only on valid gateway verification", async () => {
      // Forged amount mismatch from validation API
      vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            status: "VALID",
            tran_id: tranId,
            val_id: "FORGED_VAL",
            amount: "100.00", // tampered amount!
            currency: "BDT",
          }),
          { status: 200 }
        )
      );

      const forgedRes = await request(app)
        .post("/api/payments/sslcommerz/success")
        .send({ tran_id: tranId, val_id: "FORGED_VAL" });

      expect(forgedRes.status).toBe(303);
      expect(forgedRes.headers.location).toContain("/payment/fail");

      // Confirm booking is NOT Paid
      const afterForge = await BookingModel.findById(booking1Id).lean();
      expect(afterForge?.paymentStatus).toBe("Pending");

      // Re-initiate fresh payment & verify legitimately
      vi.spyOn(globalThis, "fetch")
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              status: "SUCCESS",
              sessionkey: "MOCK_SESSION_2",
              GatewayPageURL: "https://sandbox.sslcommerz.com/gw/2",
            }),
            { status: 200 }
          )
        )
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              status: "VALID",
              tran_id: undefined, // will inspect dynamically below
            }),
            { status: 200 }
          )
        );

      const init2 = await request(app)
        .post("/api/payments/initiate")
        .set("Authorization", `Bearer ${customer1.jwt}`)
        .send({ bookingId: booking1Id });
      expect(init2.status).toBe(201);
      const tranId2 = init2.body.data.transactionId as string;

      // Mock exact matching Validation API response
      vi.restoreAllMocks();
      vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            status: "VALID",
            tran_id: tranId2,
            val_id: "VALID_SSL_999",
            amount: "102000.00",
            currency: "BDT",
            card_type: "BKASH-BKash",
            card_issuer: "bKash",
            bank_tran_id: "BANK_999",
          }),
          { status: 200 }
        )
      );

      const validCallback = await request(app)
        .post("/api/payments/sslcommerz/success")
        .send({ tran_id: tranId2, val_id: "VALID_SSL_999" });

      expect(validCallback.status).toBe(303);
      expect(validCallback.headers.location).toContain("/payment/success");

      const paidBooking = await BookingModel.findById(booking1Id).lean();
      expect(paidBooking?.paymentStatus).toBe("Paid");

      // Duplicate payment attempt must fail
      const dupPay = await request(app)
        .post("/api/payments/initiate")
        .set("Authorization", `Bearer ${customer1.jwt}`)
        .send({ bookingId: booking1Id });
      expect(dupPay.status).toBe(409);
    });

    it("allows review only for completed+paid booking, updates package rating, and archives package safely", async () => {
      const reviewRes = await request(app)
        .post("/api/reviews")
        .set("Authorization", `Bearer ${customer1.jwt}`)
        .send({
          bookingId: booking1Id,
          rating: 5,
          reviewText:
            "Exceptional kacchi quality and punctual buffet setup for our 120 guests!",
        });
      expect(reviewRes.status).toBe(201);

      // Duplicate review blocked
      const dupReview = await request(app)
        .post("/api/reviews")
        .set("Authorization", `Bearer ${customer1.jwt}`)
        .send({
          bookingId: booking1Id,
          rating: 4,
          reviewText: "Trying to review twice should fail cleanly.",
        });
      expect(dupReview.status).toBe(409);

      // Manager1 archives package1 — preserves historical booking snapshot
      const delPkg = await request(app)
        .delete(`/api/packages/${package1Id}`)
        .set("Authorization", `Bearer ${manager1.jwt}`);
      expect(delPkg.status).toBe(200);
      expect(delPkg.body.data.archived).toBe(true);

      const bookingDetails = await request(app)
        .get(`/api/bookings/${booking1Id}`)
        .set("Authorization", `Bearer ${customer1.jwt}`);
      expect(bookingDetails.status).toBe(200);
      expect(bookingDetails.body.data.booking.packageSnapshot.packageName).toBe(
        "Royal Wedding Kacchi Feast"
      );
    });
  });

  describe("5. MongoDB Analytics Pipelines & AI Grounding Safeguards", () => {
    it("computes Manager and Admin analytics from verified Paid transactions", async () => {
      const mgrAnalytics = await request(app)
        .get("/api/analytics/manager")
        .set("Authorization", `Bearer ${manager1.jwt}`);

      expect(mgrAnalytics.status).toBe(200);
      expect(mgrAnalytics.body.data.kpis.totalRevenueReceived).toBe(102000);
      expect(mgrAnalytics.body.data.kpis.successfulTransactions).toBe(1);
      expect(mgrAnalytics.body.data.kpis.completedEvents).toBe(1);

      const adminAnalytics = await request(app)
        .get("/api/analytics/admin")
        .set("Authorization", `Bearer ${adminAgent.jwt}`);

      expect(adminAnalytics.status).toBe(200);
      expect(adminAnalytics.body.data.kpis.totalRevenueReceived).toBe(102000);
      expect(adminAnalytics.body.data.kpis.totalManagers).toBe(2);
      expect(adminAnalytics.body.data.monthlyRevenue.length).toBeGreaterThanOrEqual(1);
    });

    it("validates AI input, returns 503 when key is absent, and strips hallucinated package IDs", async () => {
      const badAi = await request(app)
        .post("/api/ai/chat")
        .send({ message: "a" });
      expect(badAi.status).toBe(400);

      // Token-saving validation caps: oversized message, history, and invalid calendar date
      const tooLongMsg = await request(app)
        .post("/api/ai/chat")
        .send({ message: "a".repeat(601) });
      expect(tooLongMsg.status).toBe(400);

      const badDateAi = await request(app)
        .post("/api/ai/chat")
        .send({
          message: "Suggest lunch for 40 guests",
          preferences: { eventDate: "2026-02-31" },
        });
      expect(badDateAi.status).toBe(400);

      const tooManyHistory = await request(app)
        .post("/api/ai/chat")
        .send({
          message: "Suggest lunch for 40 guests",
          history: Array.from({ length: 7 }, (_, i) => ({
            role: i % 2 === 0 ? "user" : "assistant",
            content: "sample turn",
          })),
        });
      expect(tooManyHistory.status).toBe(400);

      (env as { GEMINI_API_KEY: string }).GEMINI_API_KEY = "";
      const missingKeyRes = await request(app)
        .post("/api/ai/chat")
        .send({ message: "Suggest a corporate lunch for 40 guests under 25000 BDT." });
      expect(missingKeyRes.status).toBe(503);
      expect(missingKeyRes.body.error.code).toBe("AI_NOT_CONFIGURED");

      // Grounding check: mock Gemini returning 1 real ID duplicated + 1 hallucinated ID
      (env as { GEMINI_API_KEY: string }).GEMINI_API_KEY = "mock-gemini-key";
      const aiSpy = vi
        .spyOn(aiService, "generateRecommendation")
        .mockResolvedValueOnce({
          reply: "Executive Corporate Lunch fits your 40-guest budget.",
          recommendedPackageIds: [package2Id, package2Id, "000000000000000000000999"],
          suggestedQuestions: ["Can I book this for next Friday?"],
        });

      const groundedRes = await request(app)
        .post("/api/ai/chat")
        .send({
          message: "Corporate lunch for 40 guests",
          preferences: { guestCount: 40, budgetBdt: 25000 },
        });
      expect(groundedRes.status).toBe(200);
      expect(aiSpy).toHaveBeenCalledTimes(1);
      expect(aiSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          model: env.GEMINI_MODEL,
          maxOutputTokens: env.GEMINI_MAX_OUTPUT_TOKENS,
        })
      );
      expect(groundedRes.body.data.recommendedPackages).toHaveLength(1);
      expect(groundedRes.body.data.recommendedPackages[0]._id).toBe(package2Id);
      expect(groundedRes.body.data.recommendedPackages[0].estimatedTotal).toBe(
        450 * 40
      );

      // Quota/429 handling: returns 429 AI_QUOTA_EXCEEDED with Retry-After and friendly message
      const quotaErr = Object.assign(
        new Error("429 RESOURCE_EXHAUSTED: Quota exceeded. Retry in 25s."),
        { status: 429 }
      );
      aiSpy.mockRejectedValueOnce(quotaErr);
      const quotaRes = await request(app)
        .post("/api/ai/chat")
        .set("Authorization", `Bearer ${customer1.jwt}`)
        .send({ message: "Suggest a wedding buffet for 100 guests" });
      expect(quotaRes.status).toBe(429);
      expect(quotaRes.body.error.code).toBe("AI_QUOTA_EXCEEDED");
      expect(quotaRes.body.message).toBe(GEMINI_QUOTA_FALLBACK_MESSAGE);
      expect(Number(quotaRes.headers["retry-after"])).toBeGreaterThanOrEqual(5);

      // Model unavailable error does not silently switch models
      const modelNotFoundErr = Object.assign(new Error("Model not found"), {
        status: 404,
      });
      aiSpy.mockRejectedValueOnce(modelNotFoundErr);
      const modelErrRes = await request(app)
        .post("/api/ai/chat")
        .set("Authorization", `Bearer ${customer1.jwt}`)
        .send({ message: "Suggest a dinner package" });
      expect(modelErrRes.status).toBe(503);
      expect(modelErrRes.body.error.code).toBe("AI_MODEL_UNAVAILABLE");

      // Secret redaction check in error classifier
      const fakeSecret = "AIzaSyFAKEKEY1234567890123456789012345";
      const classified = classifyGeminiError(
        new Error(`Request failed for key ${fakeSecret}: 403 API_KEY_INVALID`),
        fakeSecret
      );
      expect(classified.kind).toBe("AUTH_ERROR");
      expect(classified.safeReason).not.toContain(fakeSecret);

      // Per-user rate limiting check (using a fresh authenticated limit window of 2)
      const prevPerMin = env.GEMINI_RATE_LIMIT_PER_MIN;
      (env as { GEMINI_RATE_LIMIT_PER_MIN: number }).GEMINI_RATE_LIMIT_PER_MIN = 2;
      aiSpy.mockResolvedValue({
        reply: "Grounded reply",
        recommendedPackageIds: [package2Id],
        suggestedQuestions: [],
      });
      const r1 = await request(app)
        .post("/api/ai/chat")
        .set("Authorization", `Bearer ${adminAgent.jwt}`)
        .send({ message: "Menu options please?" });
      const r2 = await request(app)
        .post("/api/ai/chat")
        .set("Authorization", `Bearer ${adminAgent.jwt}`)
        .send({ message: "What about pricing?" });
      const r3 = await request(app)
        .post("/api/ai/chat")
        .set("Authorization", `Bearer ${adminAgent.jwt}`)
        .send({ message: "Any discounts?" });
      (env as { GEMINI_RATE_LIMIT_PER_MIN: number }).GEMINI_RATE_LIMIT_PER_MIN =
        prevPerMin;
      expect(r1.status).toBe(200);
      expect(r2.status).toBe(200);
      expect(r3.status).toBe(429);
      expect(r3.body.error.code).toBe("RATE_LIMIT_EXCEEDED");

      aiSpy.mockRestore();

      // Category delete protection when active packages exist
      const delCatBlocked = await request(app)
        .delete(`/api/categories/${categoryCorporateId}`)
        .set("Authorization", `Bearer ${adminAgent.jwt}`);
      expect(delCatBlocked.status).toBe(409);

      // Deactivated manager cannot access manager endpoints
      const mgr2Profile = await ManagerProfileModel.findOne({
        user: manager2.userId,
      }).lean();
      expect(mgr2Profile).toBeTruthy();
      const deactivateRes = await request(app)
        .patch(`/api/managers/${mgr2Profile!._id}/status`)
        .set("Authorization", `Bearer ${adminAgent.jwt}`)
        .send({ activeStatus: false });
      expect(deactivateRes.status).toBe(200);

      const blockedMgrRes = await request(app)
        .get("/api/packages/manager/my-packages")
        .set("Authorization", `Bearer ${manager2.jwt}`);
      expect(blockedMgrRes.status).toBe(403);

      // Reactivate manager2
      await request(app)
        .patch(`/api/managers/${mgr2Profile!._id}/status`)
        .set("Authorization", `Bearer ${adminAgent.jwt}`)
        .send({ activeStatus: true });

      // Check notifications count
      const notifCount = await NotificationModel.countDocuments({});
      expect(notifCount).toBeGreaterThan(0);
    });

    it("supports optional menu item images, admin manager provisioning, booking moderation, wishlist, and awaiting-payment reporting", async () => {
      // Optional menu item image
      const optImgPkg = await request(app)
        .post("/api/packages")
        .set("Authorization", `Bearer ${manager2.jwt}`)
        .send({
          packageName: "Minimalist Evening Hi-Tea",
          description:
            "Curated afternoon savory & sweet platter without individual item images.",
          category: categoryCorporateId,
          packageImages: ["/images/catering/dessert-spread.jpg"],
          pricePerPerson: 320,
          minimumGuests: 30,
          includedMenuItems: [
            {
              name: "Assorted Savory Puffs",
              image: "",
              description: "Warm flaky pastries with spiced chicken filling.",
              foodCategory: "Appetizer",
            },
          ],
        });
      expect(optImgPkg.status).toBe(201);
      const optPkgId = optImgPkg.body.data._id as string;

      // Customer wishlist toggle + read
      const wishAdd = await request(app)
        .post(`/api/users/me/wishlist/${optPkgId}`)
        .set("Authorization", `Bearer ${customer1.jwt}`);
      expect(wishAdd.status).toBe(200);
      expect(wishAdd.body.data.saved).toBe(true);

      const wishList = await request(app)
        .get("/api/users/me/wishlist")
        .set("Authorization", `Bearer ${customer1.jwt}`);
      expect(wishList.status).toBe(200);
      expect(wishList.body.data).toHaveLength(1);
      expect(wishList.body.data[0]._id).toBe(optPkgId);

      // Admin directly creates & authorizes a Catering Manager
      const adminCreateMgr = await request(app)
        .post("/api/managers/admin")
        .set("Authorization", `Bearer ${adminAgent.jwt}`)
        .send({
          email: "direct.manager@caterpro.test",
          name: "Direct Chef",
          password: "StrongPass!123",
          businessName: "Direct Heritage Catering",
          businessDescription:
            "Directly authorized partner catering kitchen for executive & royal banquets.",
          contactNumber: "+8801744444444",
          address: "Dhanmondi 27, Dhaka",
        });
      expect(adminCreateMgr.status).toBe(201);
      expect(adminCreateMgr.body.data.approvalStatus).toBe("Approved");
      expect(adminCreateMgr.body.data.activeStatus).toBe(true);

      // Admin booking moderation & RBAC protection
      const nonAdminMod = await request(app)
        .patch(`/api/bookings/${booking1Id}/admin-moderate`)
        .set("Authorization", `Bearer ${customer1.jwt}`)
        .send({ isFlagged: true });
      expect(nonAdminMod.status).toBe(403);

      const adminMod = await request(app)
        .patch(`/api/bookings/${booking1Id}/admin-moderate`)
        .set("Authorization", `Bearer ${adminAgent.jwt}`)
        .send({
          isFlagged: true,
          adminNotes: "Flagged for audit verification",
        });
      expect(adminMod.status).toBe(200);
      expect(adminMod.body.data.isFlagged).toBe(true);

      // Admin transactions response includes awaitingPaymentBookings
      const adminTx = await request(app)
        .get("/api/payments/admin")
        .set("Authorization", `Bearer ${adminAgent.jwt}`);
      expect(adminTx.status).toBe(200);
      expect(Array.isArray(adminTx.body.data.awaitingPaymentBookings)).toBe(true);
    });

    it("protects Master Admin from demotion/suspension and restricts admin governance to Master Admin", async () => {
      // Bootstrapped admin holds Master Admin status
      const meMaster = await request(app)
        .get("/api/users/me")
        .set("Authorization", `Bearer ${adminAgent.jwt}`);
      expect(meMaster.status).toBe(200);
      expect(meMaster.body.data.user.isMasterAdmin).toBe(true);

      // Public signup escalation with isMasterAdmin=true is blocked
      const sneak = await signUpAndGetToken(
        "Regular Customer",
        "sneak.master@caterpro.test",
        "Password!123",
        { isMasterAdmin: true, role: "admin" }
      );
      const sneakMe = await request(app)
        .get("/api/users/me")
        .set("Authorization", `Bearer ${sneak.jwt}`);
      expect(sneakMe.status).toBe(200);
      expect(sneakMe.body.data.user.role).toBe("customer");
      expect(sneakMe.body.data.user.isMasterAdmin).toBe(false);

      // Master Admin provisions a standard sub-admin
      const createSubAdmin = await request(app)
        .post("/api/users/admin")
        .set("Authorization", `Bearer ${adminAgent.jwt}`)
        .send({
          email: "sub.admin@caterpro.test",
          name: "Operations Admin",
          password: "SubAdminPass!123",
        });
      expect(createSubAdmin.status).toBe(201);
      expect(createSubAdmin.body.data.role).toBe("admin");
      expect(createSubAdmin.body.data.isMasterAdmin).toBe(false);

      const subAdmin = await signInAndGetToken(
        "sub.admin@caterpro.test",
        "SubAdminPass!123"
      );

      // Sub-admin CANNOT demote or suspend Master Admin
      const demoteMaster = await request(app)
        .patch(`/api/users/${adminAgent.userId}/role`)
        .set("Authorization", `Bearer ${subAdmin.jwt}`)
        .send({ role: "customer" });
      expect(demoteMaster.status).toBe(403);

      const suspendMaster = await request(app)
        .patch(`/api/users/${adminAgent.userId}/role`)
        .set("Authorization", `Bearer ${subAdmin.jwt}`)
        .send({ accountStatus: "Suspended" });
      expect(suspendMaster.status).toBe(403);

      // Sub-admin CANNOT appoint another admin via POST /api/users/admin or PATCH /:id/role
      const subCreateAdmin = await request(app)
        .post("/api/users/admin")
        .set("Authorization", `Bearer ${subAdmin.jwt}`)
        .send({ email: "another@caterpro.test", name: "X", password: "Password!123" });
      expect(subCreateAdmin.status).toBe(403);

      const subPromote = await request(app)
        .patch(`/api/users/${sneak.userId}/role`)
        .set("Authorization", `Bearer ${subAdmin.jwt}`)
        .send({ role: "admin" });
      expect(subPromote.status).toBe(403);

      // Master Admin CAN demote a standard sub-admin back to customer
      const masterDemoteSub = await request(app)
        .patch(`/api/users/${subAdmin.userId}/role`)
        .set("Authorization", `Bearer ${adminAgent.jwt}`)
        .send({ role: "customer" });
      expect(masterDemoteSub.status).toBe(200);
      expect(masterDemoteSub.body.data.role).toBe("customer");
    });
  });
});

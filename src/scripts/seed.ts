import { initAuth } from "../config/auth.js";
import { connectDatabase, disconnectDatabase } from "../config/database.js";
import { env } from "../config/env.js";
import { CategoryModel } from "../modules/categories/category.model.js";
import { ManagerProfileModel } from "../modules/managers/manager.model.js";
import { CateringPackageModel } from "../modules/packages/package.model.js";
import { UserModel } from "../modules/users/user.model.js";
import { bootstrapAdmin } from "../services/adminBootstrap.js";
import { slugify } from "../utils/slugify.js";

/**
 * Development & demonstration catalog seeder.
 * Idempotent: skips existing categories, managers, and packages.
 */
async function seedDemoCatalog() {
  if (env.NODE_ENV === "production" && process.env.ALLOW_DEMO_SEED !== "true") {
    throw new Error(
      "Demo seeding is disabled in production unless ALLOW_DEMO_SEED=true is set."
    );
  }

  const demoPassword = process.env.DEMO_USER_PASSWORD;
  if (!demoPassword || demoPassword.length < 8) {
    throw new Error(
      "Set DEMO_USER_PASSWORD (min 8 chars) in your shell/.env to seed demo accounts without hardcoding credentials."
    );
  }

  const { client, db } = await connectDatabase(env.MONGODB_URI);
  const auth = initAuth(db, client);
  await bootstrapAdmin();

  async function ensureUser(
    name: string,
    email: string,
    phone: string,
    role: "customer" | "manager"
  ) {
    let user = await UserModel.findOne({ email });
    if (!user) {
      await auth.api.signUpEmail({
        body: { name, email, password: demoPassword!, phone },
      });
      user = await UserModel.findOne({ email });
    }
    if (user) {
      user.role = role;
      user.emailVerified = true;
      user.accountStatus = "Active";
      await user.save();
    }
    return user!;
  }

  const [dhakaRoyalUser, mezbanHouseUser, customerUser] = await Promise.all([
    ensureUser("Tariq Mahmud", "royal.kitchen@caterpro.demo", "+8801711000101", "manager"),
    ensureUser("Nusrat Jahan", "mezban.heritage@caterpro.demo", "+8801711000202", "manager"),
    ensureUser("Farhan Chowdhury", "farhan.guest@caterpro.demo", "+8801711000303", "customer"),
  ]);

  let royalProfile = await ManagerProfileModel.findOne({ user: dhakaRoyalUser._id });
  if (!royalProfile) {
    royalProfile = await ManagerProfileModel.create({
      user: dhakaRoyalUser._id,
      businessName: "Dastarkhwan Royal Catering",
      businessDescription:
        "Dhaka's premier wedding & diplomatic banquet caterer specializing in saffron kacchi, slow-braised Mughlai roasts, and curated live chaat stations.",
      contactNumber: "+8801711000101",
      address: "Road 71, Gulshan 2, Dhaka 1212",
      businessImage: "/images/catering/royal-wedding.jpg",
      approvalStatus: "Approved",
      activeStatus: true,
    });
  }

  let mezbanProfile = await ManagerProfileModel.findOne({ user: mezbanHouseUser._id });
  if (!mezbanProfile) {
    mezbanProfile = await ManagerProfileModel.create({
      user: mezbanHouseUser._id,
      businessName: "Mezban & Heritage Table",
      businessDescription:
        "Authentic Chattogram Mezbani feasts, corporate executive lunches, and artisanal Bengali dessert platters crafted with regional heirloom spices.",
      contactNumber: "+8801711000202",
      address: "House 18, Road 11, Banani, Dhaka 1213",
      businessImage: "/images/catering/corporate-buffet.jpg",
      approvalStatus: "Approved",
      activeStatus: true,
    });
  }

  const categorySpecs = [
    {
      name: "Royal Weddings",
      description:
        "Multi-course Mughlai, Kacchi, and formal plated banquets designed for Walima, Gaye Holud, and grand receptions.",
      image: "/images/catering/royal-wedding.jpg",
    },
    {
      name: "Corporate Events",
      description:
        "Punctual executive buffets, conference tea breaks, and boardroom lunches with seamless chafing-dish setup.",
      image: "/images/catering/corporate-buffet.jpg",
    },
    {
      name: "Birthday & Social",
      description:
        "Vibrant live pasta & grill counters, finger foods, and celebration menus for intimate birthdays and anniversaries.",
      image: "/images/catering/social-feast.jpg",
    },
    {
      name: "Traditional Mezban",
      description:
        "Rich regional Bangladeshi feasts featuring authentic Mezbani beef, kala bhuna, chana dal, and fragrant polao.",
      image: "/images/catering/mezban-feast.jpg",
    },
    {
      name: "Artisanal Desserts & Hi-Tea",
      description:
        "Saffron shahi tukra, baked gulab jamun, savory puffs, and specialty brewed tea stations.",
      image: "/images/catering/dessert-spread.jpg",
    },
  ];

  const categories = new Map<string, string>();
  for (const spec of categorySpecs) {
    const slug = slugify(spec.name);
    let cat = await CategoryModel.findOne({ slug });
    if (!cat) {
      cat = await CategoryModel.create({
        ...spec,
        slug,
        activeStatus: true,
      });
    }
    categories.set(spec.name, String(cat._id));
  }

  const packageSpecs = [
    {
      packageName: "Shahi Walima Grand Kacchi Banquet",
      slug: "shahi-walima-grand-kacchi-banquet",
      categoryName: "Royal Weddings",
      manager: dhakaRoyalUser._id,
      managerProfile: royalProfile._id,
      pricePerPerson: 950,
      minimumGuests: 150,
      featuredStatus: true,
      packageImages: [
        "/images/catering/royal-wedding.jpg",
        "/images/catering/mezban-feast.jpg",
      ],
      description:
        "Our flagship ceremonial wedding menu anchored by wood-fired basmati Mutton Kacchi, whole spiced chicken roast, pistachio borhani, and traditional saffron jorda.",
      additionalInfo:
        "Includes white-gloved service staff, brass chafing dishes, and complimentary tasting session for 4 guests after booking confirmation.",
      includedMenuItems: [
        {
          name: "Old Dhaka Basmati Mutton Kacchi",
          image: "/images/catering/royal-wedding.jpg",
          description:
            "Tender marinated goat layered with aged basmati rice, saffron milk, fried shallots, and aloo bukhara.",
          foodCategory: "Main Course",
          additionalInfo: "100% Halal pasture-raised cuts",
        },
        {
          name: "Shahi Whole Chicken Roast",
          image: "/images/catering/mezban-feast.jpg",
          description:
            "Braised in ghee, mawa, and toasted cashew paste for a velvety ceremonial glaze.",
          foodCategory: "Main Course",
        },
        {
          name: "Jali Kabab & Mint Chutney",
          image: "/images/catering/social-feast.jpg",
          description:
            "Crisp spiced beef patties finished over charcoal with fresh coriander yogurt dip.",
          foodCategory: "Starter",
        },
        {
          name: "Saffron Jorda & Shahi Firni",
          image: "/images/catering/dessert-spread.jpg",
          description:
            "Sweet fragrant rice studded with baby gulab jamun alongside slow-simmered clay-pot firni.",
          foodCategory: "Dessert",
        },
      ],
    },
    {
      packageName: "Executive Boardroom Buffet",
      slug: "executive-boardroom-buffet",
      categoryName: "Corporate Events",
      manager: mezbanProfile.user,
      managerProfile: mezbanProfile._id,
      pricePerPerson: 580,
      minimumGuests: 30,
      featuredStatus: true,
      packageImages: ["/images/catering/corporate-buffet.jpg"],
      description:
        "Balanced, crisp presentation tailored for AGMs, product launches, and corporate town halls with zero-disruption setup.",
      additionalInfo:
        "Includes biodegradable or porcelain tableware options and dedicated buffet attendants.",
      includedMenuItems: [
        {
          name: "Herb Butter Polao & Grilled Herb Chicken",
          image: "/images/catering/corporate-buffet.jpg",
          description:
            "Aromatic kalijeera rice paired with tender grilled chicken supreme in peppercorn jus.",
          foodCategory: "Main Course",
        },
        {
          name: "Thai Glass Noodle & Roasted Sesame Salad",
          image: "/images/catering/social-feast.jpg",
          description:
            "Crisp seasonal greens with citrus ginger dressing and toasted sesame.",
          foodCategory: "Salad",
        },
        {
          name: "Caramel Custard & Fresh Seasonal Fruit",
          image: "/images/catering/dessert-spread.jpg",
          description:
            "Silky baked caramel flan with sliced mango, pineapple, and melon.",
          foodCategory: "Dessert",
        },
      ],
    },
    {
      packageName: "Garden Soirée Birthday & Milestone Spread",
      slug: "garden-soiree-birthday-milestone-spread",
      categoryName: "Birthday & Social",
      manager: dhakaRoyalUser._id,
      managerProfile: royalProfile._id,
      pricePerPerson: 480,
      minimumGuests: 50,
      featuredStatus: true,
      packageImages: ["/images/catering/social-feast.jpg"],
      description:
        "Crowd-pleasing celebration menu ideal for 50 to 250 guests featuring smoky live grill skewers, chicken tehari, and chilled mint lemonade.",
      additionalInfo: "Vegetarian and mild spice options available upon request.",
      includedMenuItems: [
        {
          name: "Signature Beef & Chicken Tehari",
          image: "/images/catering/social-feast.jpg",
          description:
            "Mustard-oil infused aromatic rice cooked slowly with succulent spiced beef cubes.",
          foodCategory: "Main Course",
        },
        {
          name: "Charcoal Reshmi & Tikka Skewers",
          image: "/images/catering/corporate-buffet.jpg",
          description:
            "Smoky marinated chicken skewers served off the grill with garlic naan.",
          foodCategory: "Live Grill",
        },
        {
          name: "Fresh Mint Lemonade & Chocolate Brownie Bites",
          image: "/images/catering/dessert-spread.jpg",
          description:
            "Refreshing house-pressed citrus cooler paired with warm fudge squares.",
          foodCategory: "Beverage & Dessert",
        },
      ],
    },
    {
      packageName: "Authentic Chattogram Mezbani Feast",
      slug: "authentic-chattogram-mezbani-feast",
      categoryName: "Traditional Mezban",
      manager: mezbanProfile.user,
      managerProfile: mezbanProfile._id,
      pricePerPerson: 650,
      minimumGuests: 80,
      featuredStatus: false,
      packageImages: ["/images/catering/mezban-feast.jpg"],
      description:
        "True coastal heritage banquet prepared with hand-roasted Mezbani spice blends, bone-in Nalli Nahari, and creamy Chana Dal.",
      additionalInfo: "Served with steamed white rice, kachumber salad, and chili pickle.",
      includedMenuItems: [
        {
          name: "Chattogram Mezbani Beef & Kala Bhuna",
          image: "/images/catering/mezban-feast.jpg",
          description:
            "Slow-simmered coastal spiced beef curry with deep caramelized aromatics.",
          foodCategory: "Main Course",
        },
        {
          name: "Mezbani Chana Dal with Bone Marrow",
          image: "/images/catering/royal-wedding.jpg",
          description:
            "Velvety spiced Bengal gram simmered with marrow bones and toasted cumin.",
          foodCategory: "Accompaniment",
        },
        {
          name: "Gurer Payesh",
          image: "/images/catering/dessert-spread.jpg",
          description:
            "Date-palm jaggery rice pudding garnished with crushed pistachios.",
          foodCategory: "Dessert",
        },
      ],
    },
    {
      packageName: "Golden Afternoon Hi-Tea & Dessert Table",
      slug: "golden-afternoon-hi-tea-dessert-table",
      categoryName: "Artisanal Desserts & Hi-Tea",
      manager: dhakaRoyalUser._id,
      managerProfile: royalProfile._id,
      pricePerPerson: 360,
      minimumGuests: 40,
      featuredStatus: false,
      packageImages: ["/images/catering/dessert-spread.jpg"],
      description:
        "Curated afternoon networking and bridal shower hi-tea with savory chicken puffs, club sandwiches, shahi tukra, and Sylheti cardamom tea.",
      additionalInfo: "Ideal for corporate seminars, bridal showers, and cultural gatherings.",
      includedMenuItems: [
        {
          name: "Savory Chicken Puff & Smoked Chicken Croissant",
          image: "/images/catering/corporate-buffet.jpg",
          description:
            "Flaky golden pastry filled with herb-spiced shredded chicken.",
          foodCategory: "Savory",
        },
        {
          name: "Saffron Shahi Tukra & Baked Gulab Jamun",
          image: "/images/catering/dessert-spread.jpg",
          description:
            "Crisp brioche steeped in saffron rabri alongside warm caramelized milk dumplings.",
          foodCategory: "Dessert",
        },
        {
          name: "Sylheti Cardamom Milk Tea & Filter Coffee",
          image: "/images/catering/social-feast.jpg",
          description:
            "Live freshly brewed tea & coffee dispenser station.",
          foodCategory: "Beverage",
        },
      ],
    },
  ];

  for (const pkg of packageSpecs) {
    const exists = await CateringPackageModel.findOne({ slug: pkg.slug });
    if (!exists) {
      await CateringPackageModel.create({
        packageName: pkg.packageName,
        slug: pkg.slug,
        description: pkg.description,
        category: categories.get(pkg.categoryName),
        packageImages: pkg.packageImages,
        pricePerPerson: pkg.pricePerPerson,
        minimumGuests: pkg.minimumGuests,
        includedMenuItems: pkg.includedMenuItems,
        additionalInfo: pkg.additionalInfo,
        manager: pkg.manager,
        managerProfile: pkg.managerProfile,
        featuredStatus: pkg.featuredStatus,
        publishedStatus: true,
        isArchived: false,
      });
    }
  }

  console.info(
    `[Seed] Completed demo catalog seed. Demo customer: ${customerUser.email}, managers: ${dhakaRoyalUser.email}, ${mezbanHouseUser.email}`
  );

  await disconnectDatabase();
}

seedDemoCatalog().catch((err) => {
  console.error("Seed error:", err);
  process.exit(1);
});

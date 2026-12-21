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

  const [dhakaRoyalUser, mezbanHouseUser, saffronPlatterUser, customerUser] =
    await Promise.all([
      ensureUser("Tariq Mahmud", "royal.kitchen@caterpro.demo", "+8801711000101", "manager"),
      ensureUser("Nusrat Jahan", "mezban.heritage@caterpro.demo", "+8801711000202", "manager"),
      ensureUser("Sadia Rahman", "saffron.platter@caterpro.demo", "+8801711000404", "manager"),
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

  let saffronProfile = await ManagerProfileModel.findOne({ user: saffronPlatterUser._id });
  if (!saffronProfile) {
    saffronProfile = await ManagerProfileModel.create({
      user: saffronPlatterUser._id,
      businessName: "Saffron & Platter Events",
      businessDescription:
        "Contemporary Dhaka event caterer crafting vibrant Gaye Holud platters, executive seminar lunch boxes, and live rooftop charcoal BBQ experiences.",
      contactNumber: "+8801711000404",
      address: "House 24, Road 9A, Dhanmondi, Dhaka 1209",
      businessImage: "/images/catering/holud-feast.jpg",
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
    {
      packageName: "Gaye Holud & Mehndi Festive Platter",
      slug: "gaye-holud-mehndi-festive-platter",
      categoryName: "Royal Weddings",
      manager: saffronPlatterUser._id,
      managerProfile: saffronProfile._id,
      pricePerPerson: 720,
      minimumGuests: 100,
      featuredStatus: true,
      packageImages: [
        "/images/catering/holud-feast.jpg",
        "/images/catering/royal-wedding.jpg",
      ],
      description:
        "Vibrant pre-wedding feast crafted for Gaye Holud and Mehndi nights with saffron zafrani polao, creamy beef rezala, live puchka-chotpoti carts, and chilled mint borhani.",
      additionalInfo:
        "Includes brass serving bowls, floral marigold table styling, and dedicated live street-food attendants.",
      includedMenuItems: [
        {
          name: "Saffron Zafrani Polao & Murgh Musallam",
          image: "/images/catering/holud-feast.jpg",
          description:
            "Fragrant golden chinigura rice infused with saffron strands paired with slow-braised spiced chicken roast.",
          foodCategory: "Main Course",
        },
        {
          name: "Live Puchka, Chotpoti & Crispy Samosa Cart",
          image: "/images/catering/social-feast.jpg",
          description:
            "Freshly filled crisp puchka shells with tamarind tok, spiced chickpea chotpoti, and flaky vegetable samosas.",
          foodCategory: "Live Station",
        },
        {
          name: "Creamy Beef Rezala & Butter Garlic Naan",
          image: "/images/catering/mezban-feast.jpg",
          description:
            "Slow-cooked tender beef in white cashew, yogurt, and cardamom gravy served with warm tandoori naan.",
          foodCategory: "Main Course",
        },
        {
          name: "Roshmalai Shots & Spiced Mint Borhani",
          image: "/images/catering/dessert-spread.jpg",
          description:
            "Chilled saffron milk roshmalai cups alongside house-churned mint and roasted cumin borhani.",
          foodCategory: "Dessert & Beverage",
        },
      ],
    },
    {
      packageName: "Corporate Conference Lunch & Seminar Box",
      slug: "corporate-conference-lunch-seminar-box",
      categoryName: "Corporate Events",
      manager: saffronPlatterUser._id,
      managerProfile: saffronProfile._id,
      pricePerPerson: 420,
      minimumGuests: 20,
      featuredStatus: true,
      packageImages: [
        "/images/catering/corporate-lunch.jpg",
        "/images/catering/corporate-buffet.jpg",
      ],
      description:
        "Punctual, neatly portioned lunch spread designed for workshops, training seminars, and team offsites—available as either sleek executive bento boxes or compact table buffets.",
      additionalInfo:
        "Flexible morning/lunch delivery windows across Gulshan, Banani, Dhanmondi, and Motijheel with vegetarian swaps.",
      includedMenuItems: [
        {
          name: "Lemon Herb Grilled Chicken & Basmati Fried Rice",
          image: "/images/catering/corporate-lunch.jpg",
          description:
            "Rosemary-marinated grilled chicken breast sliced over cashew-studded fragrant basmati fried rice.",
          foodCategory: "Main Course",
        },
        {
          name: "Golden Prawn Tempura & Dipping Sauce",
          image: "/images/catering/corporate-buffet.jpg",
          description:
            "Lightly battered crisp prawns served with sweet chili soy glaze.",
          foodCategory: "Starter",
        },
        {
          name: "Mediterranean Garden Salad",
          image: "/images/catering/social-feast.jpg",
          description:
            "Cherry tomatoes, cucumber, Kalamata olives, and crumbled feta with lemon-oregano vinaigrette.",
          foodCategory: "Salad",
        },
        {
          name: "Mini Chocolate Éclair & Fresh Citrus Cooler",
          image: "/images/catering/dessert-spread.jpg",
          description:
            "Choux pastry filled with vanilla cream topped with dark chocolate ganache, paired with chilled orange-lemon juice.",
          foodCategory: "Dessert & Beverage",
        },
      ],
    },
    {
      packageName: "Old Dhaka Kala Bhuna & Mezban Combo",
      slug: "old-dhaka-kala-bhuna-mezban-combo",
      categoryName: "Traditional Mezban",
      manager: mezbanHouseUser._id,
      managerProfile: mezbanProfile._id,
      pricePerPerson: 780,
      minimumGuests: 60,
      featuredStatus: true,
      packageImages: [
        "/images/catering/kala-bhuna-feast.jpg",
        "/images/catering/mezban-feast.jpg",
      ],
      description:
        "A heritage pairing of dark caramelized Old Dhaka beef kala bhuna and aromatic morog polao, rounded out with smoky roasted eggplant bhorta, chana dal, and clay-pot baked doi.",
      additionalInfo:
        "Cooked over low flame in traditional copper degs using freshly ground heirloom garam masala.",
      includedMenuItems: [
        {
          name: "Slow-Roasted Beef Kala Bhuna",
          image: "/images/catering/kala-bhuna-feast.jpg",
          description:
            "Deeply caramelized boneless beef braised with mustard oil, fried onions, red chilies, and toasted whole spices.",
          foodCategory: "Main Course",
          additionalInfo: "Prepared fresh the morning of your event",
        },
        {
          name: "Spiced Deshi Morog Polao",
          image: "/images/catering/royal-wedding.jpg",
          description:
            "Aromatic kalijeera polao layered with tender yogurt-braised chicken and boiled egg.",
          foodCategory: "Main Course",
        },
        {
          name: "Smoked Eggplant Bhorta & Mezbani Chana Dal",
          image: "/images/catering/mezban-feast.jpg",
          description:
            "Char-roasted brinjal mashed with green chilies and shallots alongside rich spiced Bengal gram dal.",
          foodCategory: "Accompaniment",
        },
        {
          name: "Clay-Pot Baked Doi & Saffron Borhani",
          image: "/images/catering/dessert-spread.jpg",
          description:
            "Creamy caramelized sweet yogurt garnished with crushed pistachios.",
          foodCategory: "Dessert",
        },
      ],
    },
    {
      packageName: "Rooftop Live BBQ & Kebabs Night",
      slug: "rooftop-live-bbq-kebabs-night",
      categoryName: "Birthday & Social",
      manager: saffronPlatterUser._id,
      managerProfile: saffronProfile._id,
      pricePerPerson: 620,
      minimumGuests: 35,
      featuredStatus: false,
      packageImages: [
        "/images/catering/bbq-live-station.jpg",
        "/images/catering/social-feast.jpg",
      ],
      description:
        "Sizzling evening charcoal grill setup ideal for terrace parties, reunions, and winter gatherings—featuring live skewered malai boti, beef seekh kebabs, garlic naan, and mint chutney.",
      additionalInfo:
        "Includes portable smokeless charcoal grill setup, 2 live grill chefs, and serving table linens.",
      includedMenuItems: [
        {
          name: "Charcoal Chicken Malai Boti & Seekh Kebabs",
          image: "/images/catering/bbq-live-station.jpg",
          description:
            "Smoky cream-marinated chicken cubes and minced spiced beef seekh skewers served straight off the coal grill.",
          foodCategory: "Live Grill",
        },
        {
          name: "Charred Peppers, Onions & Peri-Peri Wings",
          image: "/images/catering/social-feast.jpg",
          description:
            "Blistered green chilies, sweet red onions, and tangy grilled chicken wings.",
          foodCategory: "Starter",
        },
        {
          name: "Brushed Butter Garlic Naan & Mint Chutney",
          image: "/images/catering/kala-bhuna-feast.jpg",
          description:
            "Soft hand-stretched flatbread finished with garlic herb butter alongside fresh coriander-mint dip.",
          foodCategory: "Bread & Dip",
        },
        {
          name: "Warm Brownie Skewers & Tamarind Cooler",
          image: "/images/catering/dessert-spread.jpg",
          description:
            "Fudge brownie bites paired with chilled spiced tamarind lemonade.",
          foodCategory: "Dessert & Beverage",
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
    `[Seed] Completed demo catalog seed (${packageSpecs.length} packages across ${categories.size} categories). Demo customer: ${customerUser.email}, managers: ${dhakaRoyalUser.email}, ${mezbanHouseUser.email}, ${saffronPlatterUser.email}`
  );

  await disconnectDatabase();
}

seedDemoCatalog().catch((err) => {
  console.error("Seed error:", err);
  process.exit(1);
});

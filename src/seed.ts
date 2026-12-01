import {
  AuthProvider,
  DietaryPreference,
  MeetupKind,
  MeetupStatus,
  NytoTableType,
  PriceTier,
  TablePaymentType,
  TableStatus,
  UserRole,
  VenueStaffRole,
} from "@prisma/client";
import { prisma } from "./lib/prisma";
import { genderPreferenceForTableType } from "./lib/tableType";

/** Fixed December nights so local test tables do not expire mid-week. */
function atDecember(day: number, hour: number, minute = 0): Date {
  return new Date(2026, 11, day, hour, minute, 0, 0);
}

/** Seed tables are bookable immediately — default T-3 unlock would hide Dec nights. */
function bookingOpenNow(): Date {
  return new Date(Date.now() - 60_000);
}

async function seed() {
  console.log("Seeding NYTO…");

  await prisma.meetupMessage.deleteMany();
  await prisma.meetupRegistration.deleteMany();
  await prisma.meetup.deleteMany();
  await prisma.meetupGroupMember.deleteMany();
  await prisma.meetupGroup.deleteMany();
  await prisma.chatMessage.deleteMany();
  await prisma.tableMember.deleteMany();
  await prisma.bookingGroupMember.deleteMany();
  await prisma.payment.deleteMany();
  await prisma.booking.deleteMany();
  await prisma.supperTable.deleteMany();
  await prisma.venueMenu.deleteMany();
  await prisma.venueStaff.deleteMany();
  await prisma.venue.deleteMany();
  await prisma.badge.deleteMany();

  const venues = await Promise.all([
    prisma.venue.create({
      data: {
        name: "SkyGarden Madhapur",
        address: "Road No. 36, Madhapur, Hyderabad",
        city: "Hyderabad",
        area: "Madhapur",
        lat: 17.4483,
        lng: 78.3915,
      },
    }),
    prisma.venue.create({
      data: {
        name: "Hitech Terrace",
        address: "Cyber Towers, Hitech City, Hyderabad",
        city: "Hyderabad",
        area: "Hitech City",
        lat: 17.4435,
        lng: 78.3772,
      },
    }),
    prisma.venue.create({
      data: {
        name: "Gachibowli House",
        address: "Financial District, Gachibowli, Hyderabad",
        city: "Hyderabad",
        area: "Gachibowli",
        lat: 17.4401,
        lng: 78.3489,
      },
    }),
    prisma.venue.create({
      data: {
        name: "Jubilee Supper Club",
        address: "Road No. 92, Jubilee Hills, Hyderabad",
        city: "Hyderabad",
        area: "Jubilee Hills",
        lat: 17.4308,
        lng: 78.407,
      },
    }),
    prisma.venue.create({
      data: {
        name: "Banjara Long Table",
        address: "Road No. 12, Banjara Hills, Hyderabad",
        city: "Hyderabad",
        area: "Banjara Hills",
        lat: 17.414,
        lng: 78.437,
      },
    }),
    prisma.venue.create({
      data: {
        name: "Ameerpet Kitchen",
        address: "Ameerpet Cross Roads, Hyderabad",
        city: "Hyderabad",
        area: "Ameerpet",
        lat: 17.4375,
        lng: 78.4482,
        // Partner kitchen — packages come from their dashboard; admin is view-only.
        hostedBy: "PARTNER",
      },
    }),
    prisma.venue.create({
      data: {
        name: "Kondapur Garden",
        address: "Kothaguda, Kondapur, Hyderabad",
        city: "Hyderabad",
        area: "Kondapur",
        lat: 17.467,
        lng: 78.367,
      },
    }),
    prisma.venue.create({
      data: {
        name: "Film Nagar Terrace",
        address: "Film Nagar Road, Hyderabad",
        city: "Hyderabad",
        area: "Film Nagar",
        lat: 17.4135,
        lng: 78.417,
      },
    }),
  ]);

  const menu = await prisma.venueMenu.create({
    data: {
      venueId: venues[0].id,
      name: "SkyGarden tasting",
      description:
        "I FIRST — Burrata, heirloom tomato, aged balsamic.\nII SECOND — Sea bass, saffron beurre blanc, crisp fennel.\nIII THIRD — Valrhona fondant, salted caramel, praline.",
      dietaryType: DietaryPreference.NON_VEGETARIAN,
      costPerHead: 1299,
    },
  });

  const icebreakers = [
    "What’s the last meal that genuinely surprised you?",
    "If you could eat anywhere in the world tomorrow — where?",
    "One food opinion you’d defend to the bitter end.",
  ];

  // December 2026 nights — spread across areas, prices, types, and payment styles.
  const tableSpecs: Array<{
    venueId: string;
    day: number;
    hour: number;
    minute?: number;
    tier: PriceTier;
    price: number;
    tableType: NytoTableType;
    paymentType?: TablePaymentType;
    inclusions?: string[];
    menuId?: string;
  }> = [
    {
      venueId: venues[0].id,
      day: 5,
      hour: 20,
      tier: PriceTier.EVENING,
      price: 1299,
      tableType: NytoTableType.WEEKLY,
      menuId: menu.id,
      inclusions: ["3-course dinner", "Welcome drink"],
    },
    {
      venueId: venues[1].id,
      day: 6,
      hour: 13,
      tier: PriceTier.DAYTIME,
      price: 399,
      tableType: NytoTableType.SINGLES,
      paymentType: TablePaymentType.PAY_OWN_BILL,
      inclusions: [
        "Seat & matching",
        "Complimentary soft drink",
        "Food paid at the venue",
      ],
    },
    {
      venueId: venues[2].id,
      day: 7,
      hour: 20,
      tier: PriceTier.EVENING,
      price: 999,
      tableType: NytoTableType.WEEKLY,
      inclusions: ["Dinner", "Soft drinks"],
    },
    {
      venueId: venues[3].id,
      day: 10,
      hour: 20,
      tier: PriceTier.EVENING,
      price: 1199,
      tableType: NytoTableType.COUPLES,
      inclusions: ["Dinner for two", "Shared dessert"],
    },
    {
      venueId: venues[4].id,
      day: 12,
      hour: 19,
      tier: PriceTier.EVENING,
      price: 1099,
      tableType: NytoTableType.WOMEN_LED,
      inclusions: ["Dinner", "Welcome mocktail"],
    },
    {
      venueId: venues[5].id,
      day: 13,
      hour: 12,
      minute: 30,
      tier: PriceTier.DAYTIME,
      price: 399,
      tableType: NytoTableType.WEEKLY,
      paymentType: TablePaymentType.PAY_OWN_BILL,
      inclusions: [
        "Seat & matching",
        "Complimentary snack",
        "Food paid at the venue",
      ],
    },
    {
      venueId: venues[6].id,
      day: 14,
      hour: 20,
      tier: PriceTier.EVENING,
      price: 899,
      tableType: NytoTableType.SINGLES,
      inclusions: ["Dinner", "Live ratio mix"],
    },
    {
      venueId: venues[7].id,
      day: 17,
      hour: 19,
      tier: PriceTier.EVENING,
      price: 1499,
      tableType: NytoTableType.WEEKLY,
      inclusions: ["Premium dinner", "Welcome drink"],
    },
    {
      venueId: venues[4].id,
      day: 19,
      hour: 20,
      tier: PriceTier.EVENING,
      price: 399,
      tableType: NytoTableType.SINGLES,
      paymentType: TablePaymentType.PAY_OWN_BILL,
      inclusions: [
        "Seat & matching",
        "Complimentary soft drink",
        "Food paid at the venue",
      ],
    },
    {
      venueId: venues[3].id,
      day: 20,
      hour: 13,
      tier: PriceTier.DAYTIME,
      price: 1150,
      tableType: NytoTableType.WOMEN_LED,
      inclusions: ["Lunch", "Women-led table"],
    },
  ];

  for (const spec of tableSpecs) {
    const startsAt = atDecember(spec.day, spec.hour, spec.minute ?? 0);
    // First few nights: bookable now (invite carousel testing).
    // Later nights: booking unlocks in a few days so Coming up shows a timer.
    const bookingOpensAt =
      spec.day <= 7
        ? bookingOpenNow()
        : new Date(Date.now() + (spec.day - 5) * 24 * 60 * 60 * 1000);

    await prisma.supperTable.create({
      data: {
        venueId: spec.venueId,
        menuId: spec.menuId,
        startsAt,
        bookingOpensAt,
        priceTier: spec.tier,
        seatPrice: spec.price,
        status: TableStatus.OPEN,
        tableType: spec.tableType,
        paymentType: spec.paymentType ?? TablePaymentType.ALL_INCLUSIVE,
        inclusions: spec.inclusions ?? [],
        genderPreference: genderPreferenceForTableType(spec.tableType),
        icebreakers,
      },
    });
  }

  await prisma.badge.createMany({
    data: [
      {
        code: "FIRST_TABLE",
        name: "First Table",
        description: "Attended your first NYTO supper.",
      },
      {
        code: "NEIGHBOURHOOD_REGULAR",
        name: "Neighbourhood Regular",
        description: "Three tables in the same neighbourhood.",
      },
      {
        code: "WOMEN_ONLY_TABLE",
        name: "Women-Only Table",
        description: "Joined a women-led table.",
      },
      {
        code: "CHEFS_PICK",
        name: "Chef's Pick",
        description: "Invited as a chef's pick guest.",
      },
    ],
  });

  const admin = await prisma.user.upsert({
    where: { email: "admin@nyto.app" },
    create: {
      email: "admin@nyto.app",
      authProvider: AuthProvider.EMAIL,
      role: UserRole.ADMIN,
      firstName: "NYTO",
      fullName: "NYTO Admin",
    },
    update: { role: UserRole.ADMIN },
  });

  const partnerVenue =
    venues.find(
      (v) => v.hostedBy === "PARTNER" && /Ameerpet/i.test(v.name),
    ) ??
    venues.find((v) => v.hostedBy === "PARTNER") ??
    venues[2];

  const venueOwner = await prisma.user.upsert({
    where: { email: "venue@nyto.app" },
    create: {
      email: "venue@nyto.app",
      authProvider: AuthProvider.EMAIL,
      role: UserRole.VENUE_STAFF,
      firstName: "Ameerpet",
      fullName: "Ameerpet Kitchen",
    },
    update: {
      role: UserRole.VENUE_STAFF,
      firstName: "Ameerpet",
      fullName: "Ameerpet Kitchen",
    },
  });

  // Partner portal login owns the PARTNER venue only (not NYTO-curated kitchens).
  await prisma.venueStaff.deleteMany({ where: { userId: venueOwner.id } });
  await prisma.venueStaff.create({
    data: {
      userId: venueOwner.id,
      venueId: partnerVenue.id,
      staffRole: VenueStaffRole.OWNER,
    },
  });

  const filmClub = await prisma.meetupGroup.create({
    data: {
      name: "Hyderabad Film Club",
      slug: "hyderabad-film-club",
      description: "Screenings, walks, and late talks for film people.",
      interests: ["film", "photography", "culture"],
      city: "Hyderabad",
    },
  });
  const foundersCircle = await prisma.meetupGroup.create({
    data: {
      name: "Founders Circle Hyd",
      slug: "founders-circle-hyd",
      description: "Builders who want sharp company after work.",
      interests: ["startups", "product", "networking"],
      city: "Hyderabad",
    },
  });

  await prisma.meetup.create({
    data: {
      groupId: filmClub.id,
      kind: MeetupKind.FREE,
      status: MeetupStatus.PUBLISHED,
      title: "Old city evening walk",
      description: "Charminar → lanes → chai. Casual pace, cameras welcome.",
      category: "City",
      startsAt: atDecember(8, 17, 30),
      capacity: 20,
      publicLocation: "Charminar area, Hyderabad",
      exactLocation: "Meet at Charminar west gate, near the police booth",
      hostLabel: "Film Club hosts",
      ticketAmount: 0,
    },
  });

  await prisma.meetup.create({
    data: {
      groupId: foundersCircle.id,
      kind: MeetupKind.PAID,
      status: MeetupStatus.PUBLISHED,
      title: "Founders supper — Ameerpet",
      description: "Hosted table talk for builders. Ticket includes dinner.",
      category: "Build",
      startsAt: atDecember(9, 20, 0),
      capacity: 18,
      publicLocation: "Ameerpet, Hyderabad",
      exactLocation: "Ameerpet Kitchen, Cross Roads — ask for NYTO Founders",
      venueId: partnerVenue.id,
      hostLabel: "NYTO + Ameerpet Kitchen",
      ticketAmount: 799,
    },
  });

  console.log(
    "Seed complete (Hyderabad · December 2026 tables + meetups · bookable now).",
  );
  console.log(`  admin:  ${admin.email} (${admin.role})`);
  console.log(
    `  venue:  ${venueOwner.email} (${venueOwner.role}) → ${partnerVenue.name} (${partnerVenue.hostedBy})`,
  );
  console.log(`  groups: ${filmClub.slug}, ${foundersCircle.slug}`);
}

seed()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });

/**
 * Comprehensive World Companies, Factories (OEM & Tier-1 Manufacturers), and Spare Parts Brands Directory
 * Shared between `server.ts` (`/api/v1/public/world-brands`) and all SPMP Platform & Store Search Engines.
 */

export type WorldBrandSectorId =
  | "japanese_auto"
  | "korean_auto"
  | "european_auto"
  | "american_auto"
  | "chinese_auto"
  | "heavy_trucks_machinery"
  | "generators_marine_engines"
  | "tier1_parts_factories";

export type WorldBrandVerticalScope =
  | "auto_vehicle"
  | "industrial_generator_machinery"
  | "both";

export interface WorldBrandEntry {
  id: string;
  nameEn: string;
  nameAr: string;
  sector: WorldBrandSectorId;
  vertical: WorldBrandVerticalScope;
  countryEn: string;
  countryAr: string;
  kind: "vehicle_oem" | "engine_generator_factory" | "heavy_machinery_oem" | "tier1_parts_factory";
  aliases?: string[];
}

export interface WorldBrandSectorMeta {
  id: WorldBrandSectorId;
  labelAr: string;
  labelEn: string;
}

export const WORLD_BRAND_SECTORS: readonly WorldBrandSectorMeta[] = [
  {
    id: "japanese_auto",
    labelAr: "شركات ومصانع السيارات اليابانية",
    labelEn: "Japanese Vehicle & Commercial OEMs",
  },
  {
    id: "korean_auto",
    labelAr: "شركات ومصانع السيارات والقطع الكورية",
    labelEn: "Korean Vehicle OEMs & Parts Factories",
  },
  {
    id: "european_auto",
    labelAr: "شركات ومصانع السيارات الأوروبية",
    labelEn: "European Vehicle & Commercial OEMs",
  },
  {
    id: "american_auto",
    labelAr: "شركات السيارات والشاحنات الأمريكية",
    labelEn: "American Vehicle & Heavy Truck OEMs",
  },
  {
    id: "chinese_auto",
    labelAr: "شركات ومصانع السيارات والشاحنات الصينية",
    labelEn: "Chinese Vehicle, EV & Truck OEMs",
  },
  {
    id: "heavy_trucks_machinery",
    labelAr: "مصانع الشاحنات الثقيلة والمعدات والحفارات",
    labelEn: "Heavy Trucks, Construction & Agri Factories",
  },
  {
    id: "generators_marine_engines",
    labelAr: "مصانع المولدات الكهربائية والمحركات الصناعية والبحرية",
    labelEn: "Power Generators, Industrial & Marine Engine Factories",
  },
  {
    id: "tier1_parts_factories",
    labelAr: "مصانع قطع الغيار العالمية المعتمدة (Tier-1 & Aftermarket)",
    labelEn: "World Tier-1 Spare Parts & Filtration Factories",
  },
] as const;

export const WORLD_BRANDS_CATALOG: readonly WorldBrandEntry[] = [
  // 1. Japanese Vehicle & Commercial OEMs (15)
  { id: "toyota", nameEn: "Toyota", nameAr: "تويوتا", sector: "japanese_auto", vertical: "auto_vehicle", countryEn: "Japan", countryAr: "اليابان", kind: "vehicle_oem", aliases: ["toyota genuine", "hilux", "land cruiser", "prado", "corolla", "camry", "coaster"] },
  { id: "lexus", nameEn: "Lexus", nameAr: "لكزس", sector: "japanese_auto", vertical: "auto_vehicle", countryEn: "Japan", countryAr: "اليابان", kind: "vehicle_oem", aliases: ["lx570", "lx600", "gx460"] },
  { id: "nissan", nameEn: "Nissan", nameAr: "نيسان", sector: "japanese_auto", vertical: "auto_vehicle", countryEn: "Japan", countryAr: "اليابان", kind: "vehicle_oem", aliases: ["patrol", "navara", "sunny", "urvan"] },
  { id: "infiniti", nameEn: "Infiniti", nameAr: "إنفينيتي", sector: "japanese_auto", vertical: "auto_vehicle", countryEn: "Japan", countryAr: "اليابان", kind: "vehicle_oem" },
  { id: "honda", nameEn: "Honda", nameAr: "هوندا", sector: "japanese_auto", vertical: "both", countryEn: "Japan", countryAr: "اليابان", kind: "vehicle_oem", aliases: ["accord", "civic", "cr-v", "honda power"] },
  { id: "mitsubishi", nameEn: "Mitsubishi", nameAr: "ميتسوبيشي", sector: "japanese_auto", vertical: "both", countryEn: "Japan", countryAr: "اليابان", kind: "vehicle_oem", aliases: ["pajero", "l200", "canter", "montero"] },
  { id: "mazda", nameEn: "Mazda", nameAr: "مازدا", sector: "japanese_auto", vertical: "auto_vehicle", countryEn: "Japan", countryAr: "اليابان", kind: "vehicle_oem" },
  { id: "suzuki", nameEn: "Suzuki", nameAr: "سوزوكي", sector: "japanese_auto", vertical: "auto_vehicle", countryEn: "Japan", countryAr: "اليابان", kind: "vehicle_oem", aliases: ["vitara", "jimny", "carry", "swift"] },
  { id: "subaru", nameEn: "Subaru", nameAr: "سوبارو", sector: "japanese_auto", vertical: "auto_vehicle", countryEn: "Japan", countryAr: "اليابان", kind: "vehicle_oem" },
  { id: "isuzu", nameEn: "Isuzu", nameAr: "إيسوزو", sector: "japanese_auto", vertical: "both", countryEn: "Japan", countryAr: "اليابان", kind: "vehicle_oem", aliases: ["d-max", "npr", "nqr", "isuzu diesel"] },
  { id: "daihatsu", nameEn: "Daihatsu", nameAr: "دايهاتسو", sector: "japanese_auto", vertical: "auto_vehicle", countryEn: "Japan", countryAr: "اليابان", kind: "vehicle_oem", aliases: ["terios", "delta"] },
  { id: "hino", nameEn: "Hino", nameAr: "هينو", sector: "japanese_auto", vertical: "auto_vehicle", countryEn: "Japan", countryAr: "اليابان", kind: "vehicle_oem", aliases: ["hino 300", "hino 500", "hino 700"] },
  { id: "fuso", nameEn: "Mitsubishi Fuso", nameAr: "ميتسوبيشي فوزو", sector: "japanese_auto", vertical: "auto_vehicle", countryEn: "Japan", countryAr: "اليابان", kind: "vehicle_oem", aliases: ["fuso", "canter", "super great"] },
  { id: "ud-trucks", nameEn: "UD Trucks", nameAr: "شاحنات يو دي (نيسان ديزل)", sector: "japanese_auto", vertical: "auto_vehicle", countryEn: "Japan", countryAr: "اليابان", kind: "vehicle_oem", aliases: ["nissan diesel", "quester", "croner"] },

  // 2. Korean Vehicle OEMs & Factories (14)
  { id: "hyundai", nameEn: "Hyundai", nameAr: "هيونداي", sector: "korean_auto", vertical: "both", countryEn: "South Korea", countryAr: "كوريا الجنوبية", kind: "vehicle_oem", aliases: ["tucson", "santa fe", "elantra", "sonata", "accent", "h100", "county", "mighty"] },
  { id: "kia", nameEn: "Kia", nameAr: "كيا", sector: "korean_auto", vertical: "auto_vehicle", countryEn: "South Korea", countryAr: "كوريا الجنوبية", kind: "vehicle_oem", aliases: ["sportage", "sorento", "optima", "k5", "bongo", "cerato"] },
  { id: "genesis", nameEn: "Genesis", nameAr: "جينيسيس", sector: "korean_auto", vertical: "auto_vehicle", countryEn: "South Korea", countryAr: "كوريا الجنوبية", kind: "vehicle_oem" },
  { id: "kg-mobility", nameEn: "KG Mobility (SsangYong)", nameAr: "سانج يونج (KG Mobility)", sector: "korean_auto", vertical: "auto_vehicle", countryEn: "South Korea", countryAr: "كوريا الجنوبية", kind: "vehicle_oem", aliases: ["ssangyong", "rexton", "musso"] },
  { id: "daewoo-trucks", nameEn: "Tata Daewoo Trucks", nameAr: "شاحنات دايو الكورية", sector: "korean_auto", vertical: "auto_vehicle", countryEn: "South Korea", countryAr: "كوريا الجنوبية", kind: "vehicle_oem", aliases: ["daewoo", "novas", "maxen"] },
  { id: "hyundai-mobis", nameEn: "Hyundai Mobis", nameAr: "مصنع هيونداي موبيس الأصلي", sector: "korean_auto", vertical: "auto_vehicle", countryEn: "South Korea", countryAr: "كوريا الجنوبية", kind: "tier1_parts_factory", aliases: ["mobis", "hyundai/kia genuine"] },
  { id: "mando", nameEn: "HL Mando", nameAr: "مصنع ماندو الكوري (Mando)", sector: "korean_auto", vertical: "auto_vehicle", countryEn: "South Korea", countryAr: "كوريا الجنوبية", kind: "tier1_parts_factory", aliases: ["mando"] },
  { id: "hanon", nameEn: "Hanon Systems", nameAr: "مصنع هانون للتكييف والتبريد", sector: "korean_auto", vertical: "auto_vehicle", countryEn: "South Korea", countryAr: "كوريا الجنوبية", kind: "tier1_parts_factory", aliases: ["halla"] },
  { id: "sangsin-hiq", nameEn: "Sangsin Brake (Hi-Q)", nameAr: "مصنع سانجسين فرامل (Hi-Q)", sector: "korean_auto", vertical: "auto_vehicle", countryEn: "South Korea", countryAr: "كوريا الجنوبية", kind: "tier1_parts_factory", aliases: ["hi-q", "hiq", "sangsin"] },
  { id: "ctr", nameEn: "CTR Korea", nameAr: "مصنع سي تي آر لنظام التعليق (CTR)", sector: "korean_auto", vertical: "auto_vehicle", countryEn: "South Korea", countryAr: "كوريا الجنوبية", kind: "tier1_parts_factory" },
  { id: "gmb", nameEn: "GMB", nameAr: "مصنع جي إم بي للطرمبات والصلايب (GMB)", sector: "korean_auto", vertical: "auto_vehicle", countryEn: "Japan / Korea", countryAr: "اليابان / كوريا", kind: "tier1_parts_factory" },
  { id: "phc-valeo", nameEn: "PHC Valeo", nameAr: "مصنع فاليو الكوري للكلتشات (PHC)", sector: "korean_auto", vertical: "auto_vehicle", countryEn: "South Korea", countryAr: "كوريا الجنوبية", kind: "tier1_parts_factory", aliases: ["valeo pyeonghwa"] },
  { id: "iljin", nameEn: "ILJIN Bearings", nameAr: "مصنع إلجين للرمانات والفلنجات (ILJIN)", sector: "korean_auto", vertical: "auto_vehicle", countryEn: "South Korea", countryAr: "كوريا الجنوبية", kind: "tier1_parts_factory" },
  { id: "dongil", nameEn: "DRB Dongil Belts", nameAr: "مصنع دونج إيل للسيور (Dongil)", sector: "korean_auto", vertical: "auto_vehicle", countryEn: "South Korea", countryAr: "كوريا الجنوبية", kind: "tier1_parts_factory" },

  // 3. European Vehicle OEMs (18)
  { id: "mercedes-benz", nameEn: "Mercedes-Benz", nameAr: "مرسيدس بنز", sector: "european_auto", vertical: "both", countryEn: "Germany", countryAr: "ألمانيا", kind: "vehicle_oem", aliases: ["mercedes", "actros", "atego", "arocs", "sprinter"] },
  { id: "bmw", nameEn: "BMW", nameAr: "بي إم دبليو", sector: "european_auto", vertical: "auto_vehicle", countryEn: "Germany", countryAr: "ألمانيا", kind: "vehicle_oem" },
  { id: "audi", nameEn: "Audi", nameAr: "أودي", sector: "european_auto", vertical: "auto_vehicle", countryEn: "Germany", countryAr: "ألمانيا", kind: "vehicle_oem" },
  { id: "volkswagen", nameEn: "Volkswagen", nameAr: "فولكس فاجن", sector: "european_auto", vertical: "auto_vehicle", countryEn: "Germany", countryAr: "ألمانيا", kind: "vehicle_oem", aliases: ["vw", "amarok", "transporter", "tiguan", "golf"] },
  { id: "porsche", nameEn: "Porsche", nameAr: "بورش", sector: "european_auto", vertical: "auto_vehicle", countryEn: "Germany", countryAr: "ألمانيا", kind: "vehicle_oem" },
  { id: "opel", nameEn: "Opel", nameAr: "أوبل", sector: "european_auto", vertical: "auto_vehicle", countryEn: "Germany", countryAr: "ألمانيا", kind: "vehicle_oem" },
  { id: "skoda", nameEn: "Škoda", nameAr: "شكودا", sector: "european_auto", vertical: "auto_vehicle", countryEn: "Czechia", countryAr: "التشيك", kind: "vehicle_oem", aliases: ["skoda"] },
  { id: "peugeot", nameEn: "Peugeot", nameAr: "بيجو", sector: "european_auto", vertical: "auto_vehicle", countryEn: "France", countryAr: "فرنسا", kind: "vehicle_oem", aliases: ["partner", "boxer", "landtrek"] },
  { id: "citroen", nameEn: "Citroën", nameAr: "سيتروين", sector: "european_auto", vertical: "auto_vehicle", countryEn: "France", countryAr: "فرنسا", kind: "vehicle_oem", aliases: ["citroen", "berlingo"] },
  { id: "renault", nameEn: "Renault", nameAr: "رينو", sector: "european_auto", vertical: "auto_vehicle", countryEn: "France", countryAr: "فرنسا", kind: "vehicle_oem", aliases: ["duster", "master", "kerax"] },
  { id: "dacia", nameEn: "Dacia", nameAr: "داسيا", sector: "european_auto", vertical: "auto_vehicle", countryEn: "Romania / France", countryAr: "فرنسا / رومانيا", kind: "vehicle_oem" },
  { id: "fiat", nameEn: "Fiat", nameAr: "فيات", sector: "european_auto", vertical: "auto_vehicle", countryEn: "Italy", countryAr: "إيطاليا", kind: "vehicle_oem", aliases: ["ducato", "fiat professional"] },
  { id: "iveco", nameEn: "Iveco", nameAr: "إيفيكو", sector: "european_auto", vertical: "both", countryEn: "Italy", countryAr: "إيطاليا", kind: "vehicle_oem", aliases: ["daily", "trakker", "stralis", "fpt iveco"] },
  { id: "volvo", nameEn: "Volvo", nameAr: "فولفو", sector: "european_auto", vertical: "both", countryEn: "Sweden", countryAr: "السويد", kind: "vehicle_oem", aliases: ["fh12", "fh16", "fm", "xc90"] },
  { id: "land-rover", nameEn: "Land Rover", nameAr: "لاند روفر", sector: "european_auto", vertical: "auto_vehicle", countryEn: "UK", countryAr: "بريطانيا", kind: "vehicle_oem", aliases: ["range rover", "defender", "discovery"] },
  { id: "jaguar", nameEn: "Jaguar", nameAr: "جاكوار", sector: "european_auto", vertical: "auto_vehicle", countryEn: "UK", countryAr: "بريطانيا", kind: "vehicle_oem" },
  { id: "mini", nameEn: "MINI", nameAr: "ميني كوبر", sector: "european_auto", vertical: "auto_vehicle", countryEn: "UK / Germany", countryAr: "بريطانيا", kind: "vehicle_oem" },
  { id: "seat", nameEn: "SEAT / Cupra", nameAr: "سيات / كوبرا", sector: "european_auto", vertical: "auto_vehicle", countryEn: "Spain", countryAr: "إسبانيا", kind: "vehicle_oem" },

  // 4. American Vehicle & Heavy Truck OEMs (15)
  { id: "ford", nameEn: "Ford", nameAr: "فورد", sector: "american_auto", vertical: "auto_vehicle", countryEn: "USA", countryAr: "أمريكا", kind: "vehicle_oem", aliases: ["motorcraft", "f-150", "ranger", "explorer", "expedition", "transit"] },
  { id: "chevrolet", nameEn: "Chevrolet", nameAr: "شيفروليه", sector: "american_auto", vertical: "auto_vehicle", countryEn: "USA", countryAr: "أمريكا", kind: "vehicle_oem", aliases: ["tahoe", "silverado", "suburban", "acdelco"] },
  { id: "gmc", nameEn: "GMC", nameAr: "جي إم سي", sector: "american_auto", vertical: "auto_vehicle", countryEn: "USA", countryAr: "أمريكا", kind: "vehicle_oem", aliases: ["yukon", "sierra"] },
  { id: "cadillac", nameEn: "Cadillac", nameAr: "كاديلاك", sector: "american_auto", vertical: "auto_vehicle", countryEn: "USA", countryAr: "أمريكا", kind: "vehicle_oem", aliases: ["escalade"] },
  { id: "jeep", nameEn: "Jeep", nameAr: "جيب", sector: "american_auto", vertical: "auto_vehicle", countryEn: "USA", countryAr: "أمريكا", kind: "vehicle_oem", aliases: ["wrangler", "grand cherokee", "mopar"] },
  { id: "dodge", nameEn: "Dodge", nameAr: "دودج", sector: "american_auto", vertical: "auto_vehicle", countryEn: "USA", countryAr: "أمريكا", kind: "vehicle_oem", aliases: ["charger", "durango"] },
  { id: "ram", nameEn: "Ram Trucks", nameAr: "رام للشاحنات", sector: "american_auto", vertical: "auto_vehicle", countryEn: "USA", countryAr: "أمريكا", kind: "vehicle_oem", aliases: ["ram 1500", "ram 2500"] },
  { id: "chrysler", nameEn: "Chrysler / Mopar", nameAr: "كرايسلر / موبار", sector: "american_auto", vertical: "auto_vehicle", countryEn: "USA", countryAr: "أمريكا", kind: "vehicle_oem", aliases: ["mopar"] },
  { id: "tesla", nameEn: "Tesla", nameAr: "تسلا", sector: "american_auto", vertical: "auto_vehicle", countryEn: "USA", countryAr: "أمريكا", kind: "vehicle_oem" },
  { id: "freightliner", nameEn: "Freightliner", nameAr: "شاحنات فرايتلاينر", sector: "american_auto", vertical: "auto_vehicle", countryEn: "USA", countryAr: "أمريكا", kind: "vehicle_oem", aliases: ["cascadia", "detroit diesel"] },
  { id: "kenworth", nameEn: "Kenworth", nameAr: "شاحنات كينوورث", sector: "american_auto", vertical: "auto_vehicle", countryEn: "USA", countryAr: "أمريكا", kind: "vehicle_oem" },
  { id: "peterbilt", nameEn: "Peterbilt", nameAr: "شاحنات بيتربيلت", sector: "american_auto", vertical: "auto_vehicle", countryEn: "USA", countryAr: "أمريكا", kind: "vehicle_oem" },
  { id: "mack", nameEn: "Mack Trucks", nameAr: "شاحنات ماك", sector: "american_auto", vertical: "auto_vehicle", countryEn: "USA", countryAr: "أمريكا", kind: "vehicle_oem" },
  { id: "international", nameEn: "International (Navistar)", nameAr: "شاحنات إنترناشيونال", sector: "american_auto", vertical: "auto_vehicle", countryEn: "USA", countryAr: "أمريكا", kind: "vehicle_oem", aliases: ["navistar"] },

  // 5. Chinese Vehicle, EV & Commercial OEMs (23)
  { id: "changan", nameEn: "Changan", nameAr: "شانجان", sector: "chinese_auto", vertical: "auto_vehicle", countryEn: "China", countryAr: "الصين", kind: "vehicle_oem", aliases: ["cs35", "cs75", "cs95", "alsvin", "hunter"] },
  { id: "geely", nameEn: "Geely", nameAr: "جيلي", sector: "chinese_auto", vertical: "auto_vehicle", countryEn: "China", countryAr: "الصين", kind: "vehicle_oem", aliases: ["coolray", "monjaro", "emgrand", "tugella"] },
  { id: "chery", nameEn: "Chery", nameAr: "شيري", sector: "chinese_auto", vertical: "auto_vehicle", countryEn: "China", countryAr: "الصين", kind: "vehicle_oem", aliases: ["tiggo", "arrizo"] },
  { id: "haval", nameEn: "Haval", nameAr: "هافال", sector: "chinese_auto", vertical: "auto_vehicle", countryEn: "China", countryAr: "الصين", kind: "vehicle_oem", aliases: ["h6", "jolion", "h9", "dargo"] },
  { id: "gwm", nameEn: "Great Wall (GWM / Poer)", nameAr: "جريت وول (باور / ونجل)", sector: "chinese_auto", vertical: "auto_vehicle", countryEn: "China", countryAr: "الصين", kind: "vehicle_oem", aliases: ["great wall", "wingle", "poer"] },
  { id: "tank", nameEn: "TANK", nameAr: "تانك (TANK 300 / 500)", sector: "chinese_auto", vertical: "auto_vehicle", countryEn: "China", countryAr: "الصين", kind: "vehicle_oem", aliases: ["tank 300", "tank 500"] },
  { id: "mg", nameEn: "MG Motor", nameAr: "إم جي (MG)", sector: "chinese_auto", vertical: "auto_vehicle", countryEn: "China / UK", countryAr: "الصين / بريطانيا", kind: "vehicle_oem", aliases: ["mg5", "mg6", "zs", "rx5", "rx8"] },
  { id: "byd", nameEn: "BYD", nameAr: "بي واي دي (BYD)", sector: "chinese_auto", vertical: "auto_vehicle", countryEn: "China", countryAr: "الصين", kind: "vehicle_oem", aliases: ["han", "tang", "atto 3", "qin", "song"] },
  { id: "jetour", nameEn: "Jetour", nameAr: "جيتور", sector: "chinese_auto", vertical: "auto_vehicle", countryEn: "China", countryAr: "الصين", kind: "vehicle_oem", aliases: ["t2", "x70", "x90", "dashing"] },
  { id: "gac", nameEn: "GAC Motor", nameAr: "جي أيه سي (GAC)", sector: "chinese_auto", vertical: "auto_vehicle", countryEn: "China", countryAr: "الصين", kind: "vehicle_oem", aliases: ["gs8", "gs4", "empow"] },
  { id: "jac", nameEn: "JAC Motors", nameAr: "جاك (JAC)", sector: "chinese_auto", vertical: "auto_vehicle", countryEn: "China", countryAr: "الصين", kind: "vehicle_oem", aliases: ["t8", "jac truck"] },
  { id: "foton", nameEn: "Foton", nameAr: "فوتون", sector: "chinese_auto", vertical: "auto_vehicle", countryEn: "China", countryAr: "الصين", kind: "vehicle_oem", aliases: ["tunland", "aumark", "auman"] },
  { id: "dongfeng", nameEn: "Dongfeng (DFM)", nameAr: "دونج فينج", sector: "chinese_auto", vertical: "auto_vehicle", countryEn: "China", countryAr: "الصين", kind: "vehicle_oem", aliases: ["dfac", "rich 6"] },
  { id: "faw", nameEn: "FAW / Hongqi", nameAr: "فاو / هونشي", sector: "chinese_auto", vertical: "auto_vehicle", countryEn: "China", countryAr: "الصين", kind: "vehicle_oem", aliases: ["jiefang", "bestune", "hongqi"] },
  { id: "sinotruk-howo", nameEn: "Sinotruk (HOWO)", nameAr: "سينوتراك هاوو (HOWO)", sector: "chinese_auto", vertical: "auto_vehicle", countryEn: "China", countryAr: "الصين", kind: "vehicle_oem", aliases: ["howo", "sitrak"] },
  { id: "shacman", nameEn: "Shacman", nameAr: "شاحنات شاكمان", sector: "chinese_auto", vertical: "auto_vehicle", countryEn: "China", countryAr: "الصين", kind: "vehicle_oem", aliases: ["f3000", "x3000"] },
  { id: "maxus", nameEn: "Maxus (SAIC)", nameAr: "ماكسوس", sector: "chinese_auto", vertical: "auto_vehicle", countryEn: "China", countryAr: "الصين", kind: "vehicle_oem", aliases: ["t60", "t90", "v80"] },
  { id: "baic", nameEn: "BAIC", nameAr: "بايك (BJ40)", sector: "chinese_auto", vertical: "auto_vehicle", countryEn: "China", countryAr: "الصين", kind: "vehicle_oem", aliases: ["bj40", "bj80"] },
  { id: "omoda-jaecoo", nameEn: "Omoda & Jaecoo", nameAr: "أومودا وجايكو", sector: "chinese_auto", vertical: "auto_vehicle", countryEn: "China", countryAr: "الصين", kind: "vehicle_oem", aliases: ["omoda", "jaecoo", "exeed"] },
  { id: "yutong", nameEn: "Yutong Bus", nameAr: "حافلات يوتونج", sector: "chinese_auto", vertical: "auto_vehicle", countryEn: "China", countryAr: "الصين", kind: "vehicle_oem", aliases: ["king long", "higer"] },

  // 6. Heavy Trucks, Construction & Agricultural Factories (22)
  { id: "man-trucks", nameEn: "MAN Truck & Bus", nameAr: "شاحنات وحافلات مان (MAN)", sector: "heavy_trucks_machinery", vertical: "both", countryEn: "Germany", countryAr: "ألمانيا", kind: "heavy_machinery_oem", aliases: ["man", "tgx", "tgs", "tga"] },
  { id: "scania", nameEn: "Scania", nameAr: "شاحنات ومولدات سكانيا", sector: "heavy_trucks_machinery", vertical: "both", countryEn: "Sweden", countryAr: "السويد", kind: "heavy_machinery_oem" },
  { id: "daf", nameEn: "DAF Trucks", nameAr: "شاحنات داف (DAF)", sector: "heavy_trucks_machinery", vertical: "auto_vehicle", countryEn: "Netherlands", countryAr: "هولندا", kind: "heavy_machinery_oem", aliases: ["xf", "cf"] },
  { id: "renault-trucks", nameEn: "Renault Trucks", nameAr: "شاحنات رينو الثقيلة", sector: "heavy_trucks_machinery", vertical: "auto_vehicle", countryEn: "France", countryAr: "فرنسا", kind: "heavy_machinery_oem" },
  { id: "tata-motors", nameEn: "Tata Motors", nameAr: "تاتا موتورز", sector: "heavy_trucks_machinery", vertical: "auto_vehicle", countryEn: "India", countryAr: "الهند", kind: "heavy_machinery_oem" },
  { id: "ashok-leyland", nameEn: "Ashok Leyland", nameAr: "أشوك ليلاند", sector: "heavy_trucks_machinery", vertical: "auto_vehicle", countryEn: "India", countryAr: "الهند", kind: "heavy_machinery_oem" },
  { id: "kamaz", nameEn: "KAMAZ", nameAr: "شاحنات كاماز", sector: "heavy_trucks_machinery", vertical: "auto_vehicle", countryEn: "Russia", countryAr: "روسيا", kind: "heavy_machinery_oem" },
  { id: "caterpillar", nameEn: "Caterpillar (CAT)", nameAr: "كاتربيلر (CAT)", sector: "heavy_trucks_machinery", vertical: "industrial_generator_machinery", countryEn: "USA", countryAr: "أمريكا", kind: "heavy_machinery_oem", aliases: ["cat", "caterpillar", "c9", "c15", "3406", "3512"] },
  { id: "komatsu", nameEn: "Komatsu", nameAr: "كوماتسو للمعدات الثقيلة", sector: "heavy_trucks_machinery", vertical: "industrial_generator_machinery", countryEn: "Japan", countryAr: "اليابان", kind: "heavy_machinery_oem", aliases: ["pc200", "d155"] },
  { id: "jcb", nameEn: "JCB", nameAr: "جي سي بي (JCB)", sector: "heavy_trucks_machinery", vertical: "industrial_generator_machinery", countryEn: "UK", countryAr: "بريطانيا", kind: "heavy_machinery_oem", aliases: ["3cx", "4cx"] },
  { id: "hitachi-cm", nameEn: "Hitachi Construction", nameAr: "معدات وحفارات هيتاشي", sector: "heavy_trucks_machinery", vertical: "industrial_generator_machinery", countryEn: "Japan", countryAr: "اليابان", kind: "heavy_machinery_oem", aliases: ["zaxis"] },
  { id: "kobelco", nameEn: "Kobelco", nameAr: "حفارات كوبيلكو", sector: "heavy_trucks_machinery", vertical: "industrial_generator_machinery", countryEn: "Japan", countryAr: "اليابان", kind: "heavy_machinery_oem" },
  { id: "liebherr", nameEn: "Liebherr", nameAr: "معدات ورافعات ليبهير", sector: "heavy_trucks_machinery", vertical: "industrial_generator_machinery", countryEn: "Germany / Switzerland", countryAr: "ألمانيا", kind: "heavy_machinery_oem" },
  { id: "doosan-develon", nameEn: "Doosan / Develon", nameAr: "دوسان / ديفيلون للمعدات والمحركات", sector: "heavy_trucks_machinery", vertical: "industrial_generator_machinery", countryEn: "South Korea", countryAr: "كوريا الجنوبية", kind: "heavy_machinery_oem", aliases: ["doosan", "develon"] },
  { id: "bobcat", nameEn: "Bobcat", nameAr: "بوبكات", sector: "heavy_trucks_machinery", vertical: "industrial_generator_machinery", countryEn: "USA", countryAr: "أمريكا", kind: "heavy_machinery_oem" },
  { id: "case-nh", nameEn: "CASE / New Holland", nameAr: "كيس ونيوهولاند للمعدات والحراثات", sector: "heavy_trucks_machinery", vertical: "industrial_generator_machinery", countryEn: "USA / Italy", countryAr: "أمريكا / إيطاليا", kind: "heavy_machinery_oem", aliases: ["case", "new holland", "cnh"] },
  { id: "sany", nameEn: "SANY Heavy Industry", nameAr: "مصنع ساني للمعدات الثقيلة (SANY)", sector: "heavy_trucks_machinery", vertical: "industrial_generator_machinery", countryEn: "China", countryAr: "الصين", kind: "heavy_machinery_oem" },
  { id: "xcmg", nameEn: "XCMG / LiuGong / Shantui", nameAr: "مصانع XCMG وليوجونج وشانتوي", sector: "heavy_trucks_machinery", vertical: "industrial_generator_machinery", countryEn: "China", countryAr: "الصين", kind: "heavy_machinery_oem", aliases: ["xcmg", "liugong", "shantui", "zoomlion"] },
  { id: "john-deere", nameEn: "John Deere", nameAr: "جون دير للحراثات والمحركات", sector: "heavy_trucks_machinery", vertical: "industrial_generator_machinery", countryEn: "USA", countryAr: "أمريكا", kind: "heavy_machinery_oem" },
  { id: "massey-ferguson", nameEn: "Massey Ferguson", nameAr: "ماسي فيرجسون للحراثات الزراعية", sector: "heavy_trucks_machinery", vertical: "industrial_generator_machinery", countryEn: "UK / USA", countryAr: "بريطانيا", kind: "heavy_machinery_oem", aliases: ["agco", "fendt", "claas"] },
  { id: "atlas-copco", nameEn: "Atlas Copco / Ingersoll Rand", nameAr: "أطلس كوبكو لضواغط الهواء والمولدات", sector: "heavy_trucks_machinery", vertical: "industrial_generator_machinery", countryEn: "Sweden", countryAr: "السويد", kind: "heavy_machinery_oem", aliases: ["ingersoll rand"] },

  // 7. Power Generators, Industrial & Marine Engine Factories (23)
  { id: "perkins", nameEn: "Perkins", nameAr: "مصنع بيركنز للمحركات والمولدات (Perkins)", sector: "generators_marine_engines", vertical: "industrial_generator_machinery", countryEn: "UK", countryAr: "بريطانيا", kind: "engine_generator_factory", aliases: ["perkins genuine", "1104", "1103", "1106", "400 series", "2000 series", "4000 series"] },
  { id: "cummins", nameEn: "Cummins", nameAr: "مصنع كمنز للمحركات والمولدات (Cummins)", sector: "generators_marine_engines", vertical: "industrial_generator_machinery", countryEn: "USA", countryAr: "أمريكا", kind: "engine_generator_factory", aliases: ["6bt", "6ct", "nta855", "k19", "qsb", "qsk", "onan"] },
  { id: "deutz", nameEn: "DEUTZ", nameAr: "مصنع دويتز الألماني للمحركات (DEUTZ)", sector: "generators_marine_engines", vertical: "industrial_generator_machinery", countryEn: "Germany", countryAr: "ألمانيا", kind: "engine_generator_factory", aliases: ["f4l912", "bf6m", "2012", "1013"] },
  { id: "mtu", nameEn: "MTU (Rolls-Royce Power)", nameAr: "مصنع إم تي يو رولز رويس (MTU)", sector: "generators_marine_engines", vertical: "industrial_generator_machinery", countryEn: "Germany", countryAr: "ألمانيا", kind: "engine_generator_factory", aliases: ["mtu 2000", "mtu 4000", "rolls-royce"] },
  { id: "yanmar", nameEn: "Yanmar", nameAr: "مصنع يانمار الياباني للديزل والبحرية", sector: "generators_marine_engines", vertical: "industrial_generator_machinery", countryEn: "Japan", countryAr: "اليابان", kind: "engine_generator_factory" },
  { id: "kubota", nameEn: "Kubota", nameAr: "مصنع كوبوتا للمحركات والحراثات", sector: "generators_marine_engines", vertical: "industrial_generator_machinery", countryEn: "Japan", countryAr: "اليابان", kind: "engine_generator_factory" },
  { id: "volvo-penta", nameEn: "Volvo Penta", nameAr: "فولفو بنتا للمولدات والمحركات البحرية", sector: "generators_marine_engines", vertical: "industrial_generator_machinery", countryEn: "Sweden", countryAr: "السويد", kind: "engine_generator_factory", aliases: ["tad", "twd"] },
  { id: "fg-wilson", nameEn: "FG Wilson", nameAr: "مولدات إف جي ويلسون (FG Wilson)", sector: "generators_marine_engines", vertical: "industrial_generator_machinery", countryEn: "UK", countryAr: "بريطانيا", kind: "engine_generator_factory" },
  { id: "kohler-sdmo", nameEn: "Kohler / SDMO", nameAr: "مولدات كوهلر وإس دي إم أو (SDMO)", sector: "generators_marine_engines", vertical: "industrial_generator_machinery", countryEn: "USA / France", countryAr: "فرنسا / أمريكا", kind: "engine_generator_factory", aliases: ["sdmo", "kohler"] },
  { id: "stamford", nameEn: "Stamford AvK", nameAr: "مصنع ستامفورد لرؤوس التوليد وAVR", sector: "generators_marine_engines", vertical: "industrial_generator_machinery", countryEn: "UK", countryAr: "بريطانيا", kind: "engine_generator_factory", aliases: ["sx460", "sx440", "as440", "mx341", "newage stamford"] },
  { id: "leroy-somer", nameEn: "Leroy-Somer", nameAr: "مصنع ليروي سومر للمولدات وAVR", sector: "generators_marine_engines", vertical: "industrial_generator_machinery", countryEn: "France", countryAr: "فرنسا", kind: "engine_generator_factory", aliases: ["r250", "r438", "r450"] },
  { id: "mecc-alte", nameEn: "Mecc Alte", nameAr: "مصنع ميك ألتي الإيطالي للمولدات", sector: "generators_marine_engines", vertical: "industrial_generator_machinery", countryEn: "Italy", countryAr: "إيطاليا", kind: "engine_generator_factory", aliases: ["sr7", "uvr6"] },
  { id: "deep-sea-dse", nameEn: "Deep Sea Electronics (DSE)", nameAr: "مصنع ديب سي لشاشات التحكم (DSE)", sector: "generators_marine_engines", vertical: "industrial_generator_machinery", countryEn: "UK", countryAr: "بريطانيا", kind: "engine_generator_factory", aliases: ["dse", "dse7320", "dse6020", "dse4520"] },
  { id: "comap", nameEn: "ComAp / Woodward", nameAr: "مصنع كوماب ووودوارد لمنظمات المولدات", sector: "generators_marine_engines", vertical: "industrial_generator_machinery", countryEn: "Czechia / USA", countryAr: "التشيك / أمريكا", kind: "engine_generator_factory", aliases: ["woodward", "gac governor"] },
  { id: "lister-petter", nameEn: "Lister Petter", nameAr: "محركات ليستر بيتر الإنجليزية", sector: "generators_marine_engines", vertical: "industrial_generator_machinery", countryEn: "UK", countryAr: "بريطانيا", kind: "engine_generator_factory" },
  { id: "lombardini", nameEn: "Lombardini", nameAr: "محركات لومبارديني الإيطالية", sector: "generators_marine_engines", vertical: "industrial_generator_machinery", countryEn: "Italy", countryAr: "إيطاليا", kind: "engine_generator_factory" },
  { id: "baudouin", nameEn: "Baudouin", nameAr: "مصنع بودوان الفرنسي للمولدات والبحرية", sector: "generators_marine_engines", vertical: "industrial_generator_machinery", countryEn: "France", countryAr: "فرنسا", kind: "engine_generator_factory" },
  { id: "weichai", nameEn: "Weichai Power", nameAr: "مصنع ويتشاي للمحركات والمولدات", sector: "generators_marine_engines", vertical: "industrial_generator_machinery", countryEn: "China", countryAr: "الصين", kind: "engine_generator_factory" },
  { id: "yuchai-sdec", nameEn: "Yuchai / Shangchai (SDEC)", nameAr: "مصنع يوتشاي وشانجتشاي للديزل", sector: "generators_marine_engines", vertical: "industrial_generator_machinery", countryEn: "China", countryAr: "الصين", kind: "engine_generator_factory", aliases: ["yuchai", "sdec", "shangchai", "ricardo"] },
  { id: "mhi-engine", nameEn: "Mitsubishi Heavy Industries (MHI)", nameAr: "ميتسوبيشي للصناعات الثقيلة والمولدات", sector: "generators_marine_engines", vertical: "industrial_generator_machinery", countryEn: "Japan", countryAr: "اليابان", kind: "engine_generator_factory", aliases: ["mhi", "s6r", "s12r", "s16r"] },
  { id: "wartsila", nameEn: "Wärtsilä / MAN Energy", nameAr: "فارتسيلا ومان لمحطات الطاقة والبحرية", sector: "generators_marine_engines", vertical: "industrial_generator_machinery", countryEn: "Finland / Germany", countryAr: "فنلندا / ألمانيا", kind: "engine_generator_factory", aliases: ["wartsila", "man energy"] },

  // 8. World Tier-1 Spare Parts, Filtration, Braking & Suspension Factories (46)
  { id: "bosch", nameEn: "Bosch", nameAr: "مصنع بوش الألماني (Bosch)", sector: "tier1_parts_factories", vertical: "both", countryEn: "Germany", countryAr: "ألمانيا", kind: "tier1_parts_factory", aliases: ["robert bosch", "common rail"] },
  { id: "denso", nameEn: "DENSO", nameAr: "مصنع دينسو الياباني الأصلي (DENSO)", sector: "tier1_parts_factories", vertical: "both", countryEn: "Japan", countryAr: "اليابان", kind: "tier1_parts_factory", aliases: ["denso iridium", "denso injector"] },
  { id: "delphi", nameEn: "Delphi (PHINIA)", nameAr: "مصنع دلفي لأنظمة الحقن والديزل (Delphi)", sector: "tier1_parts_factories", vertical: "both", countryEn: "UK / USA", countryAr: "بريطانيا / أمريكا", kind: "tier1_parts_factory", aliases: ["lucas", "cav", "hartridge"] },
  { id: "valeo", nameEn: "Valeo", nameAr: "مصنع فاليو الفرنسي (Valeo)", sector: "tier1_parts_factories", vertical: "auto_vehicle", countryEn: "France", countryAr: "فرنسا", kind: "tier1_parts_factory" },
  { id: "continental-vdo", nameEn: "Continental / VDO", nameAr: "مصنع كونتيننتال وفي دي أو (VDO)", sector: "tier1_parts_factories", vertical: "both", countryEn: "Germany", countryAr: "ألمانيا", kind: "tier1_parts_factory", aliases: ["vdo", "contitech"] },
  { id: "magneti-marelli", nameEn: "Magneti Marelli", nameAr: "مصنع مانييتي ماريلي الإيطالي", sector: "tier1_parts_factories", vertical: "auto_vehicle", countryEn: "Italy", countryAr: "إيطاليا", kind: "tier1_parts_factory" },
  { id: "hella", nameEn: "HELLA", nameAr: "مصنع هيلا للإضاءة والكهرباء (HELLA)", sector: "tier1_parts_factories", vertical: "both", countryEn: "Germany", countryAr: "ألمانيا", kind: "tier1_parts_factory" },
  { id: "ngk-ntk", nameEn: "NGK / NTK", nameAr: "مصنع إن جي كي للبواجي والحساسات (NGK)", sector: "tier1_parts_factories", vertical: "auto_vehicle", countryEn: "Japan", countryAr: "اليابان", kind: "tier1_parts_factory", aliases: ["ngk", "ntk"] },
  { id: "hitachi-astemo", nameEn: "Hitachi Astemo / Tokico", nameAr: "مصنع هيتاشي أستيمو وتوكيكو", sector: "tier1_parts_factories", vertical: "auto_vehicle", countryEn: "Japan", countryAr: "اليابان", kind: "tier1_parts_factory", aliases: ["tokico", "nissin"] },
  { id: "mann-filter", nameEn: "MANN-FILTER", nameAr: "مصنع مان فلتر الألماني (MANN-FILTER)", sector: "tier1_parts_factories", vertical: "both", countryEn: "Germany", countryAr: "ألمانيا", kind: "tier1_parts_factory", aliases: ["mann+hummel", "mann"] },
  { id: "fleetguard", nameEn: "Fleetguard (Cummins Filtration)", nameAr: "مصنع فليت جارد للفلاتر الثقيلة (Fleetguard)", sector: "tier1_parts_factories", vertical: "industrial_generator_machinery", countryEn: "USA", countryAr: "أمريكا", kind: "tier1_parts_factory", aliases: ["lf", "ff", "fs"] },
  { id: "donaldson", nameEn: "Donaldson", nameAr: "مصنع دونالدسون للفلاتر الصناعية (Donaldson)", sector: "tier1_parts_factories", vertical: "industrial_generator_machinery", countryEn: "USA", countryAr: "أمريكا", kind: "tier1_parts_factory", aliases: ["p55", "p553004"] },
  { id: "baldwin", nameEn: "Baldwin Filters", nameAr: "مصنع بالدوين للفلاتر (Baldwin)", sector: "tier1_parts_factories", vertical: "industrial_generator_machinery", countryEn: "USA", countryAr: "أمريكا", kind: "tier1_parts_factory" },
  { id: "racor-parker", nameEn: "Racor (Parker Filtration)", nameAr: "مصنع راكور لفواصل المياه والديزل (Racor)", sector: "tier1_parts_factories", vertical: "industrial_generator_machinery", countryEn: "USA", countryAr: "أمريكا", kind: "tier1_parts_factory", aliases: ["parker", "2020pm", "r90p", "500fg", "900fg", "1000fg"] },
  { id: "mahle", nameEn: "MAHLE / Knecht", nameAr: "مصنع ماهلي للبساتم والفلاتر (MAHLE)", sector: "tier1_parts_factories", vertical: "both", countryEn: "Germany", countryAr: "ألمانيا", kind: "tier1_parts_factory", aliases: ["knecht", "clevite"] },
  { id: "hengst", nameEn: "Hengst Filter", nameAr: "مصنع هينجست الألماني للفلاتر", sector: "tier1_parts_factories", vertical: "both", countryEn: "Germany", countryAr: "ألمانيا", kind: "tier1_parts_factory" },
  { id: "sakura-vic", nameEn: "Sakura / VIC Filters", nameAr: "مصانع ساكورا وفيك اليابانية للفلاتر", sector: "tier1_parts_factories", vertical: "both", countryEn: "Japan / Indonesia", countryAr: "اليابان", kind: "tier1_parts_factory", aliases: ["sakura", "vic", "union sangyo", "wix"] },
  { id: "aisin", nameEn: "AISIN", nameAr: "مصنع آيسين الياباني للقير والكلتش (AISIN)", sector: "tier1_parts_factories", vertical: "auto_vehicle", countryEn: "Japan", countryAr: "اليابان", kind: "tier1_parts_factory" },
  { id: "exedy", nameEn: "EXEDY", nameAr: "مصنع إكسيدي الياباني للكلتشات (EXEDY)", sector: "tier1_parts_factories", vertical: "auto_vehicle", countryEn: "Japan", countryAr: "اليابان", kind: "tier1_parts_factory", aliases: ["daikin clutch"] },
  { id: "zf-sachs", nameEn: "ZF / Lemförder / SACHS / TRW", nameAr: "مجموعة زد إف وساكس وليمفوردر وتي آر دبليو", sector: "tier1_parts_factories", vertical: "both", countryEn: "Germany", countryAr: "ألمانيا", kind: "tier1_parts_factory", aliases: ["zf", "sachs", "lemforder", "lemförder", "trw", "wabco"] },
  { id: "luk-ina-fag", nameEn: "Schaeffler (LuK / INA / FAG)", nameAr: "مصانع شيفلر (LuK / INA / FAG)", sector: "tier1_parts_factories", vertical: "both", countryEn: "Germany", countryAr: "ألمانيا", kind: "tier1_parts_factory", aliases: ["luk", "ina", "fag"] },
  { id: "borgwarner-garrett", nameEn: "BorgWarner / Garrett / Holset", nameAr: "مصانع التيربو العالمية (Garrett / Holset / BorgWarner)", sector: "tier1_parts_factories", vertical: "both", countryEn: "USA / UK", countryAr: "أمريكا / بريطانيا", kind: "tier1_parts_factory", aliases: ["garrett", "holset", "schwitzer", "ihi turbo"] },
  { id: "knorr-bremse", nameEn: "Knorr-Bremse / WABCO", nameAr: "مصنع كنور برمزه ووابكو لفرامل الشاحنات", sector: "tier1_parts_factories", vertical: "auto_vehicle", countryEn: "Germany", countryAr: "ألمانيا", kind: "tier1_parts_factory", aliases: ["wabco", "knorr"] },
  { id: "brembo", nameEn: "Brembo", nameAr: "مصنع بريمبو الإيطالي للفرامل (Brembo)", sector: "tier1_parts_factories", vertical: "auto_vehicle", countryEn: "Italy", countryAr: "إيطاليا", kind: "tier1_parts_factory" },
  { id: "akebono-advics", nameEn: "Akebono / ADVICS / Nisshinbo", nameAr: "مصانع أكيبونو وأدفيكس اليابانية للفرامل", sector: "tier1_parts_factories", vertical: "auto_vehicle", countryEn: "Japan", countryAr: "اليابان", kind: "tier1_parts_factory", aliases: ["akebono", "advics", "nisshinbo"] },
  { id: "ate-textar-ferodo", nameEn: "ATE / Textar / Ferodo", nameAr: "مصانع فرامل تيكستار وفيرودو وأيه تي إي", sector: "tier1_parts_factories", vertical: "auto_vehicle", countryEn: "Germany / UK", countryAr: "ألمانيا", kind: "tier1_parts_factory", aliases: ["ate", "textar", "ferodo", "jurid", "bendix"] },
  { id: "kyb", nameEn: "KYB (Kayaba)", nameAr: "مصنع كايابا الياباني للمساعدات (KYB)", sector: "tier1_parts_factories", vertical: "auto_vehicle", countryEn: "Japan", countryAr: "اليابان", kind: "tier1_parts_factory", aliases: ["kayaba"] },
  { id: "bilstein-monroe", nameEn: "Bilstein / Monroe", nameAr: "مصنع بيلشتاين ومونرو للمساعدات", sector: "tier1_parts_factories", vertical: "auto_vehicle", countryEn: "Germany / USA", countryAr: "ألمانيا / أمريكا", kind: "tier1_parts_factory", aliases: ["bilstein", "monroe", "febi bilstein", "meyle"] },
  { id: "five55-sankei", nameEn: "555 Sankei Japan", nameAr: "مصنع ثلاث خمسات الياباني للأذرعة والجوزات (555)", sector: "tier1_parts_factories", vertical: "auto_vehicle", countryEn: "Japan", countryAr: "اليابان", kind: "tier1_parts_factory", aliases: ["555", "sankei"] },
  { id: "skf", nameEn: "SKF", nameAr: "مصنع إس كي إف السويدي للرمانات (SKF)", sector: "tier1_parts_factories", vertical: "both", countryEn: "Sweden", countryAr: "السويد", kind: "tier1_parts_factory" },
  { id: "nsk-koyo-ntn", nameEn: "NSK / Koyo (JTEKT) / NTN", nameAr: "مصانع الرمانات اليابانية (Koyo / NSK / NTN)", sector: "tier1_parts_factories", vertical: "both", countryEn: "Japan", countryAr: "اليابان", kind: "tier1_parts_factory", aliases: ["nsk", "koyo", "jtekt", "ntn", "nachi"] },
  { id: "timken", nameEn: "Timken Bearings", nameAr: "مصنع تيمكن الأمريكي للرمانات الثقيلة", sector: "tier1_parts_factories", vertical: "both", countryEn: "USA", countryAr: "أمريكا", kind: "tier1_parts_factory" },
  { id: "victor-reinz-elring", nameEn: "Victor Reinz / Elring / NOK", nameAr: "مصانع الوجيهات والصوف (Victor Reinz / Elring / NOK)", sector: "tier1_parts_factories", vertical: "both", countryEn: "Germany / Japan", countryAr: "ألمانيا / اليابان", kind: "tier1_parts_factory", aliases: ["victor reinz", "elring", "nok", "corteco", "fel-pro", "payen"] },
  { id: "npr-rik-tp", nameEn: "NPR / RIK / TP / Kolbenschmidt", nameAr: "مصانع الشنابر والبساتم (NPR / RIK / KS / Izumi)", sector: "tier1_parts_factories", vertical: "both", countryEn: "Japan / Germany", countryAr: "اليابان / ألمانيا", kind: "tier1_parts_factory", aliases: ["npr", "rik", "teikoku", "kolbenschmidt", "taiho", "daido", "ndc"] },
  { id: "gates-dayco-bando", nameEn: "Gates / Dayco / Bando / Mitsuboshi", nameAr: "مصانع السيور والخراطيم (Gates / Bando / Dayco)", sector: "tier1_parts_factories", vertical: "both", countryEn: "USA / Japan", countryAr: "أمريكا / اليابان", kind: "tier1_parts_factory", aliases: ["gates", "dayco", "bando", "mitsuboshi"] },
  { id: "nissens-koyorad", nameEn: "Nissens / Koyorad / Behr", nameAr: "مصانع الرديترات والتبريد (Koyorad / Nissens / Behr)", sector: "tier1_parts_factories", vertical: "both", countryEn: "Japan / Europe", countryAr: "اليابان / أوروبا", kind: "tier1_parts_factory", aliases: ["nissens", "koyorad", "behr"] },
  { id: "shell-mobil-castrol", nameEn: "Shell / Mobil / Castrol / Liqui Moly", nameAr: "مصانع الزيوت والشحوم العالمية (Shell / Mobil / Castrol / Liqui Moly)", sector: "tier1_parts_factories", vertical: "both", countryEn: "Global", countryAr: "عالمي", kind: "tier1_parts_factory", aliases: ["shell", "mobil", "castrol", "liqui moly", "total", "valvoline", "motul", "petromin", "caltex"] },
] as const;

export interface MatchablePartLike {
  brand: string;
  nameAr?: string;
  nameEn?: string;
  fitments?: Array<{
    make: string;
    model?: string;
    specNote?: string;
  }>;
}

export function findWorldBrandEntry(value: string): WorldBrandEntry | undefined {
  const clean = value.trim().toLowerCase();
  if (!clean || clean === "all") return undefined;
  return WORLD_BRANDS_CATALOG.find(
    (b) =>
      b.id === clean ||
      b.nameEn.toLowerCase() === clean ||
      b.nameAr.toLowerCase() === clean ||
      (b.aliases || []).some((al) => al.toLowerCase() === clean)
  );
}

/**
 * Checks whether a spare part matches a selected world company, factory, or brand
 * across `part.brand`, `part.fitments[].make`, `part.fitments[].model`, `part.fitments[].specNote`,
 * and known OEM/factory aliases.
 */
export function partMatchesWorldBrand(
  part: MatchablePartLike,
  selectedBrandOrMake: string
): boolean {
  const raw = selectedBrandOrMake.trim().toLowerCase();
  if (!raw || raw === "all") return true;

  const entry = findWorldBrandEntry(raw);
  const tokens = new Set<string>([raw]);
  if (entry) {
    tokens.add(entry.nameEn.toLowerCase());
    tokens.add(entry.nameAr.toLowerCase());
    // Also add primary root word if multi-word (e.g., "Caterpillar (CAT)" -> "caterpillar", "MANN-FILTER" -> "mann")
    const rootWord = entry.nameEn
      .split(/[/(]/)[0]
      .trim()
      .toLowerCase();
    if (rootWord.length >= 3) tokens.add(rootWord);
    for (const al of entry.aliases || []) {
      if (al.trim().length >= 2) tokens.add(al.trim().toLowerCase());
    }
  }

  const haystacks: string[] = [
    (part.brand || "").toLowerCase(),
    (part.nameEn || "").toLowerCase(),
    (part.nameAr || "").toLowerCase(),
  ];
  for (const fit of part.fitments || []) {
    if (fit.make) haystacks.push(fit.make.toLowerCase());
    if (fit.model) haystacks.push(fit.model.toLowerCase());
    if (fit.specNote) haystacks.push(fit.specNote.toLowerCase());
  }

  for (const token of tokens) {
    if (!token) continue;
    for (const h of haystacks) {
      if (!h) continue;
      if (h === token || h.includes(token)) return true;
    }
  }
  return false;
}

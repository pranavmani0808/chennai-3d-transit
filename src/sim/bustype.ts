import type { LiveBus } from "./bus.ts";

export type BusType = "ordinary" | "express" | "deluxe" | "evdeluxe" | "ac" | "gold" | "small" | "pink";

/**
 * MTC's kinds of bus. Fares are for 1 stage and for the longest trip: https://mtcbus.tn.gov.in/Home/fares (read on 29 December 2026).
 * Services a day are from https://mtcbus.tn.gov.in/Home/busservices, whose total of 3,988 leaves out the premium ones.
 * Free travel on express and deluxe buses too since 2 October 2026 (Vettri Payanam).
 */
export const BUS_TYPES = [
  { id: "ordinary", name: "Ordinary", board: "#ffffff", ink: "#111418", fare: [5, 24], about: "White board with black letters. The lowest fare, and it stops at every stop.", services: 1712, free: true, unsure: true },
  { id: "express", name: "Express", board: "#12833f", ink: "#ffffff", fare: [7, 35], about: "Green board with white letters. Skips the smaller stops, so long trips are faster.", services: 20, free: true, unsure: true },
  { id: "deluxe", name: "Deluxe", board: "#1d5fd1", ink: "#ffffff", fare: [11, 49], about: "Blue or LED board. Better seats and lights, and doors that close by themselves.", services: 1343, free: true, unsure: false },
  { id: "evdeluxe", name: "Electric Deluxe", board: "#14161a", ink: "#ffb02e", fare: [11, 49], about: "LED board. A quiet low-floor electric bus without AC, at the deluxe fare.", services: 400, free: true, unsure: false },
  { id: "ac", name: "Electric AC", board: "#14161a", ink: "#ffb02e", fare: [15, 80], about: "LED board. A low-floor electric bus, fully air-conditioned.", services: 355, free: false, unsure: false },
  { id: "gold", name: "MTC Gold", board: "#14161a", ink: "#ffd766", fare: [50, 150], about: "Gold electric AC bus with Wi-Fi, charging and cushioned seats. Book a seat in the Chennai One app; nobody stands. Runs as P570S and P91.", services: 9, free: false, unsure: false },
  { id: "small", name: "Small", board: "#ffffff", ink: "#111418", fare: [7, 35], about: "A short bus for narrow roads, often to a metro or train station.", services: 146, free: false, unsure: true },
  { id: "pink", name: "Pink", board: "#ffffff", ink: "#b01468", fare: [5, 24], about: "Pink, so that women can see from afar that they ride free. The ordinary fare for others.", services: 12, free: true, unsure: false },
] as const satisfies readonly { id: BusType; name: string; board: string; ink: string; fare: readonly [number, number]; about: string; services: number; free: boolean; unsure: boolean }[];

/** Which kind a live bus is, or null where its data does not say: the timetable's own kind is often not the bus that comes. */
export function busType({ kinds }: Pick<LiveBus, "kinds">): BusType | null {
  const is = (k: LiveBus["kinds"][number]) => kinds.includes(k);
  if (is("Premium")) return "gold";
  if (is("AC")) return "ac";
  if (is("Small bus")) return "small";
  if (is("Express")) return "express";
  // MTC runs its low-floor buses without AC at the deluxe fare.
  if (!is("Deluxe") && !is("Low floor")) return null;
  return is("Electric") ? "evdeluxe" : "deluxe";
}

/** MTC's depots on 12 October 2026: name, Tamil name, buses, services a day, and whether its buses are electric. https://mtcbus.tn.gov.in/Home/fleet_scheduled_services */
export const DEPOTS: readonly (readonly [string, string, number, number, boolean])[] = [
  ["Adyar", "அடையாறு", 196, 184, false],
  ["Thiruvanmiyur", "திருவான்மியூர்", 123, 113, false],
  ["Mandaveli", "மந்தைவெளி", 77, 65, false],
  ["Kannagi Nagar", "கண்ணகி நகர்", 52, 46, false],
  ["Perumbakkam", "பெரும்பாக்கம்", 142, 142, true],
  ["Semmencheri", "செம்மஞ்சேரி", 43, 40, false],
  ["T. Nagar", "தி.நகர்", 85, 69, false],
  ["Saidapet", "சைதாப்பேட்டை", 103, 96, false],
  ["K.K. Nagar", "கே.கே.நகர்", 203, 180, false],
  ["Adambakkam", "ஆதம்பாக்கம்", 83, 72, false],
  ["Alandur", "ஆலந்தூர்", 80, 80, true],
  ["Chromepet", "குரோம்பேட்டை", 160, 142, false],
  ["Tambaram", "தாம்பரம்", 209, 193, false],
  ["Chromepet 2", "குரோம்பேட்டை 2", 91, 85, false],
  ["Kilambakkam", "கிளாம்பாக்கம்", 125, 117, false],
  ["Kundrathur", "குன்றத்தூர்", 40, 36, false],
  ["Iyyappanthangal", "ஐயப்பன்தாங்கல்", 145, 135, false],
  ["Vadapalani", "வடபழனி", 178, 168, false],
  ["Poonamallee", "பூந்தமல்லி", 140, 140, true],
  ["Koyambedu", "கோயம்பேடு", 176, 164, false],
  ["Central 1", "சென்ட்ரல் 1", 98, 98, true],
  ["Ayanavaram", "அயனாவரம்", 121, 113, false],
  ["Perambur", "பெரம்பூர்", 132, 125, false],
  ["Basin Bridge", "பேசின் பிரிட்ஜ்", 81, 76, false],
  ["Anna Nagar East", "அண்ணா நகர் கிழக்கு", 41, 35, false],
  ["Central 2", "சென்ட்ரல் 2", 50, 50, true],
  ["Anna Nagar", "அண்ணா நகர்", 206, 191, false],
  ["Ambathur", "அம்பத்தூர்", 160, 148, false],
  ["Avadi", "ஆவடி", 196, 168, false],
  ["Vyasarpadi", "வியாசர்பாடி", 140, 140, true],
  ["Tondiarpet 1", "தண்டையார்பேட்டை 1", 105, 105, true],
  ["Tondiarpet 2", "தண்டையார்பேட்டை 2", 141, 130, false],
  ["Ennore", "எண்ணூர்", 95, 84, false],
  ["Madhavaram", "மாதவரம்", 158, 149, false],
  ["Padiyanallur", "பாடியநல்லூர்", 129, 109, false],
];

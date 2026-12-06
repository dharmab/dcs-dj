// Port of SkyEye's pkg/encyclopedia/aircraft.go, limited to the fields DCS DJ uses.
// Unlike SkyEye's variants(), this port copies threatRadius to every variant.

export type AircraftTag =
  "FixedWing" | "RotaryWing" | "Unarmed" | "Fighter" | "Attack";

export interface Aircraft {
  /** The Name property in ACMI telemetry. */
  acmiShortName: string;
  tags: ReadonlySet<AircraftTag>;
  platformDesignation: string;
  typeDesignation: string;
  /** Threat radius in nautical miles, or 0 if unset. */
  threatRadius: number;
}

export const SAR1_IR_THREAT = 15;
export const SAR2_AR1_THREAT = 25;
export const EXTENDED_THREAT = 35;

/** Port of SkyEye's Aircraft.ThreatRadius(). */
export function threatRadius(a: Aircraft): number {
  if (a.threatRadius !== 0 || a.tags.has("Unarmed")) {
    return a.threatRadius;
  }
  if (a.tags.has("RotaryWing")) {
    return 3;
  }
  if (a.tags.has("Attack")) {
    return SAR1_IR_THREAT;
  }
  return SAR2_AR1_THREAT;
}

interface Data {
  acmiShortName?: string;
  tags: AircraftTag[];
  platformDesignation: string;
  typeDesignation?: string;
  threatRadius?: number | undefined;
}

function aircraft(d: Data & { acmiShortName: string }): Aircraft {
  return {
    acmiShortName: d.acmiShortName,
    tags: new Set(d.tags),
    platformDesignation: d.platformDesignation,
    typeDesignation: d.typeDesignation ?? d.platformDesignation,
    threatRadius: d.threatRadius ?? 0,
  };
}

/** Maps ACMI name suffixes to type designation suffixes. */
function variants(data: Data, naming: Record<string, string>): Aircraft[] {
  return Object.entries(naming).map(([nameSuffix, designationSuffix]) =>
    aircraft({
      ...data,
      acmiShortName:
        (data.acmiShortName ?? data.platformDesignation) + nameSuffix,
      typeDesignation:
        (data.typeDesignation ?? data.platformDesignation) + designationSuffix,
    }),
  );
}

const flanker: Data = {
  tags: ["FixedWing", "Fighter"],
  platformDesignation: "Su-27",
  threatRadius: SAR2_AR1_THREAT,
};
const oh58: Data = {
  tags: ["RotaryWing", "Unarmed"],
  platformDesignation: "OH-58",
};

const all: Aircraft[] = [
  ...variants(
    { tags: ["FixedWing", "Attack"], platformDesignation: "A-10" },
    { A: "A", C: "C", C_2: "C" },
  ),
  ...variants(
    { tags: ["RotaryWing", "Attack"], platformDesignation: "AH-64" },
    { A: "A", D: "D", D_BLK_II: "D" },
  ),
  ...variants(
    {
      tags: ["FixedWing", "Fighter"],
      platformDesignation: "C-101",
      threatRadius: SAR1_IR_THREAT,
    },
    { CC: "CC", EB: "EB" },
  ),
  ...variants(
    { tags: ["RotaryWing", "Unarmed"], platformDesignation: "CH-47" },
    { D: "D", Fbl1: "F" },
  ),
  ...variants(
    { tags: ["FixedWing", "Unarmed"], platformDesignation: "C-130" },
    { "": "", "J-30": "J-30" },
  ),
  ...variants(
    {
      tags: ["FixedWing", "Fighter"],
      platformDesignation: "F-86",
      threatRadius: SAR1_IR_THREAT,
    },
    { F: "F", "F FC": "F", "F Sabre": "F" },
  ),
  ...variants(
    { tags: ["FixedWing", "Fighter"], platformDesignation: "F-4" },
    { "E-45MC": "E", E: "E" },
  ),
  ...variants(
    { tags: ["FixedWing", "Fighter"], platformDesignation: "F-5" },
    { E: "E", "E-3": "E", "E-3 FC": "E" },
  ),
  ...variants(
    {
      tags: ["FixedWing", "Fighter"],
      platformDesignation: "F-14",
      threatRadius: EXTENDED_THREAT,
    },
    {
      "A-135-GR-Early": "A",
      "A-135-GR": "A",
      "A-95-GR": "A",
      A: "A",
      B: "B",
      BU: "B",
    },
  ),
  ...variants(
    {
      tags: ["FixedWing", "Fighter"],
      platformDesignation: "F-15",
      threatRadius: EXTENDED_THREAT,
    },
    { C: "C", ESE: "E" },
  ),
  ...variants(
    {
      tags: ["FixedWing", "Fighter"],
      platformDesignation: "F-16",
      threatRadius: EXTENDED_THREAT,
    },
    { A: "A", "A MLU": "A", C_50: "C", "C bl.50": "C", "C bl.52d": "C" },
  ),
  ...variants(
    {
      tags: ["FixedWing", "Fighter"],
      platformDesignation: "FA-18",
      threatRadius: EXTENDED_THREAT,
    },
    { A: "A", C: "C", C_hornet: "C" },
  ),
  ...variants(
    { tags: ["RotaryWing", "Attack"], platformDesignation: "Ka-50" },
    { "": "", _3: "" },
  ),
  ...variants(
    { tags: ["RotaryWing", "Attack", "Unarmed"], platformDesignation: "Mi-24" },
    { P: "P", V: "V" },
  ),
  ...variants(
    {
      acmiShortName: "Mirage-F1",
      tags: ["FixedWing", "Fighter"],
      platformDesignation: "Mirage F1",
    },
    Object.fromEntries(
      [
        "AD",
        "AZ",
        "B",
        "BD",
        "BE",
        "BQ",
        "C-200",
        "C",
        "CE",
        "CG",
        "CH",
        "CJ",
        "CK",
        "CR",
        "CT",
        "CZ",
        "DDA",
        "ED",
        "EDA",
        "EE",
        "EH",
        "EQ",
        "JA",
        "M-CE",
        "M-EE",
      ].map((v) => [v, v]),
    ),
  ),
  ...["L", "M", "Minigun", "Mistral"].map((v) =>
    aircraft({
      acmiShortName: "SA342" + v,
      tags: ["RotaryWing", "Unarmed"],
      platformDesignation: "SA 342",
    }),
  ),
  ...variants(
    {
      tags: ["FixedWing"],
      platformDesignation: "MiG-15",
      threatRadius: SAR1_IR_THREAT,
    },
    { bis: "bis", "bis FC": "bis" },
  ),
  ...variants(
    {
      tags: ["FixedWing", "Fighter"],
      platformDesignation: "Su-24",
      threatRadius: SAR1_IR_THREAT,
    },
    { M: "M", MR: "MR" },
  ),
  ...variants(
    {
      tags: ["FixedWing", "Fighter"],
      platformDesignation: "MiG-25",
      threatRadius: SAR1_IR_THREAT,
    },
    { PD: "PD", RBT: "RBT" },
  ),
  ...variants(
    { tags: ["FixedWing", "Fighter"], platformDesignation: "MiG-29" },
    { " Fulcrum": "A", A: "A", G: "A", S: "S" },
  ),
  ...variants(
    {
      tags: ["FixedWing", "Attack"],
      platformDesignation: "Su-25",
      threatRadius: SAR2_AR1_THREAT,
    },
    { "": "A", T: "T", TM: "TM" },
  ),
  aircraft({
    acmiShortName: "KC-135",
    tags: ["FixedWing", "Unarmed"],
    platformDesignation: "KC-135",
  }),
  aircraft({
    acmiShortName: "KC135MPRS",
    tags: ["FixedWing", "Unarmed"],
    platformDesignation: "KC-135",
  }),
  ...variants(
    {
      tags: ["FixedWing", "Fighter"],
      platformDesignation: "L-39",
      threatRadius: SAR1_IR_THREAT,
    },
    { C: "C", ZA: "ZA" },
  ),
  ...variants(
    {
      tags: ["FixedWing", "Fighter"],
      platformDesignation: "MB-339",
      threatRadius: SAR1_IR_THREAT,
    },
    { A: "A", "A/PAN": "A" },
  ),
  ...variants(
    { tags: ["FixedWing", "Unarmed"], platformDesignation: "S-3" },
    { B: "B", "B Tanker": "B" },
  ),
  ...variants(
    {
      tags: ["FixedWing", "Fighter"],
      platformDesignation: "Tornado",
      threatRadius: SAR1_IR_THREAT,
    },
    { " IDS": "IDS", " GR4": "GR4" },
  ),
  ...variants(
    { tags: ["FixedWing", "Unarmed"], platformDesignation: "MQ-9" },
    { "": "", " Reaper": "" },
  ),

  ...(
    [
      ["A-4E-C", ["FixedWing", "Attack"], "A-4", "A-4E", SAR1_IR_THREAT],
      ["A6E", ["FixedWing", "Attack"], "A-6", "A-6E"],
      ["A-20G", ["FixedWing", "Unarmed"], "A-20", "A-20G"],
      ["A-50", ["FixedWing", "Unarmed"], "A-50", "A-50"],
      ["AH-1W", ["RotaryWing", "Attack"], "AH-1", "AH-1W"],
      ["AJS37", ["FixedWing", "Attack"], "AJS37", "AJS37", SAR1_IR_THREAT],
      ["AV8BNA", ["FixedWing", "Attack"], "AV-8", "AV-8B", SAR1_IR_THREAT],
      ["An-26B", ["FixedWing", "Unarmed"], "An-26", "An-26B"],
      ["An-30M", ["FixedWing", "Unarmed"], "An-30", "An-30M"],
      ["B-17G", ["FixedWing", "Unarmed"], "B-17", "B-17G"],
      ["B-52H", ["FixedWing", "Unarmed"], "B-52", "B-52H"],
      ["B-1B", ["FixedWing", "Unarmed"], "B-1", "B-1B"],
      ["C-17A", ["FixedWing", "Unarmed"], "C-17", "C-17A"],
      ["C-47", ["FixedWing", "Unarmed"], "C-47", "C-47"],
      ["CH-53E", ["RotaryWing", "Unarmed"], "CH-53", "CH-53E"],
      ["E-2C", ["FixedWing", "Unarmed"], "E-2", "E-2C"],
      ["E-3A", ["FixedWing", "Unarmed"], "E-3", "E-3A"],
      ["F-100D", ["FixedWing", "Fighter"], "F-100", "F-100D", SAR1_IR_THREAT],
      ["F-117A", ["FixedWing", "Unarmed"], "F-117", "F-117A"],
      ["H-6J", ["FixedWing", "Unarmed"], "Tu-16", "H-6J"],
      ["IL-76MD", ["FixedWing", "Unarmed"], "Il-76", "Il-76MD"],
      ["IL-78M", ["FixedWing", "Unarmed"], "Il-78", "Il-78M"],
      [
        "J-11A",
        flanker.tags,
        flanker.platformDesignation,
        "J-11A",
        flanker.threatRadius,
      ],
      ["JF-17", ["FixedWing", "Fighter"], "JF-17", "JF-17", EXTENDED_THREAT],
      ["KA-27", ["RotaryWing", "Unarmed"], "Ka-27", "Ka-27"],
      ["KC130", ["FixedWing", "Unarmed"], "KC-130", "KC-130"],
      ["KJ-2000", ["FixedWing", "Unarmed"], "KJ-2000", "KJ-2000"],
      [
        "M-2000C",
        ["FixedWing", "Fighter"],
        "Mirage 2000",
        "Mirage 2000C",
        SAR2_AR1_THREAT,
      ],
      ["Mi-8MT", ["RotaryWing", "Unarmed"], "Mi-8", "Mi-8MT"],
      ["Mi-26", ["RotaryWing", "Unarmed"], "Mi-26", "Mi-26"],
      ["Mi-28N", ["RotaryWing", "Attack"], "Mi-28", "Mi-28N"],
      [
        "MiG-19P",
        ["FixedWing", "Fighter"],
        "MiG-19",
        "MiG-19P",
        SAR1_IR_THREAT,
      ],
      [
        "MiG-21Bis",
        ["FixedWing", "Fighter"],
        "MiG-21",
        "MiG-21bis",
        SAR1_IR_THREAT,
      ],
      [
        "MiG-23MLD",
        ["FixedWing", "Fighter"],
        "MiG-23",
        "MiG-23MLD",
        SAR1_IR_THREAT,
      ],
      [
        "MiG-27K",
        ["FixedWing", "Fighter"],
        "MiG-27",
        "MiG-27K",
        SAR1_IR_THREAT,
      ],
      ["MiG-31", ["FixedWing", "Fighter"], "MiG-31", "MiG-31", SAR2_AR1_THREAT],
      [
        "M2000-5",
        ["FixedWing", "Fighter"],
        "Mirage 2000",
        "Mirage 2000-5",
        SAR2_AR1_THREAT,
      ],
      ["MQ-1", ["FixedWing", "Unarmed"], "MQ-1", "MQ-1A"],
      ["RQ-1A Predator", ["FixedWing", "Unarmed"], "RQ-1", "RQ-1A"],
      ["OH-58D", oh58.tags, oh58.platformDesignation, "OH-58D"],
      ["OH58D", oh58.tags, oh58.platformDesignation, "OH-58D"],
      ["SH-3W", ["RotaryWing", "Unarmed"], "SH-3", "SH-3W"],
      ["SH-60B", ["RotaryWing", "Unarmed"], "SH-60", "SH-60B"],
      ["Su-17M4", ["FixedWing", "Fighter"], "Su-17", "Su-17M4", SAR1_IR_THREAT],
      [
        "Su-27",
        flanker.tags,
        flanker.platformDesignation,
        "Su-27",
        flanker.threatRadius,
      ],
      [
        "Su-30",
        flanker.tags,
        flanker.platformDesignation,
        "Su-30",
        flanker.threatRadius,
      ],
      [
        "Su-33",
        flanker.tags,
        flanker.platformDesignation,
        "Su-33",
        flanker.threatRadius,
      ],
      [
        "Su-34",
        ["FixedWing", "Fighter"],
        "Su-34",
        "Su-34",
        flanker.threatRadius,
      ],
      ["Tu-22M3", ["FixedWing", "Unarmed"], "Tu-22", "Tu-22M"],
      ["Tu-95MS", ["FixedWing", "Unarmed"], "Tu-95", "Tu-95MS"],
      ["Tu-142", ["FixedWing", "Unarmed"], "Tu-142", "Tu-142"],
      ["Tu-160", ["FixedWing", "Unarmed"], "Tu-160", "Tu-160"],
      ["UH-1H", ["RotaryWing", "Unarmed"], "UH-1", "UH-1H"],
      ["UH-60A", ["RotaryWing", "Unarmed"], "UH-60", "UH-60A"],
    ] as [string, AircraftTag[], string, string, number?][]
  ).map(([acmiShortName, tags, platformDesignation, typeDesignation, radius]) =>
    aircraft({
      acmiShortName,
      tags,
      platformDesignation,
      typeDesignation,
      threatRadius: radius,
    }),
  ),
];

const lookup = new Map(all.map((a) => [a.acmiShortName, a]));

/** Returns the encyclopedia entry for an ACMI Name property. */
export function getAircraft(
  acmiName: string | undefined,
): Aircraft | undefined {
  return acmiName === undefined ? undefined : lookup.get(acmiName);
}

/**
 * Returns the type designation for an ACMI Name property, or the ACMI name
 * if the aircraft is missing from the encyclopedia.
 */
export function aircraftDisplayName(acmiName: string | undefined): string {
  const a = getAircraft(acmiName);
  if (a) {
    return a.typeDesignation;
  }
  return acmiName ?? "";
}

/** Rating for aircraft missing from the encyclopedia, matching a Fighter with SkyEye's default threat radius. */
const UNKNOWN_AIRCRAFT_RATING = 3;

/**
 * Returns the aircraft rating (0, 2, 3, or 4).
 * Override keys match the ACMI name, the type designation, or the platform designation.
 */
export function aircraftRating(
  acmiName: string | undefined,
  overrides: Record<string, number>,
): number {
  const a = getAircraft(acmiName);
  const keys = [acmiName, a?.typeDesignation, a?.platformDesignation];
  for (const key of keys) {
    const hasOverride = key !== undefined && overrides[key] !== undefined;
    if (hasOverride) {
      return overrides[key]!;
    }
  }
  if (!a) {
    return UNKNOWN_AIRCRAFT_RATING;
  }
  if (a.tags.has("Unarmed")) {
    return 0;
  }
  if (a.tags.has("Attack")) {
    return 2;
  }
  const radius = threatRadius(a);
  if (radius <= SAR1_IR_THREAT) {
    return 2;
  }
  if (radius <= SAR2_AR1_THREAT) {
    return 3;
  }
  return 4;
}

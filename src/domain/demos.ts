/** The camera views a demonstration can be rendered from, and what each adds to the file name. */
export const DEMO_VIEWS = { front: "", back: "-rear", muscles: "-muscles" } as const

export type DemoView = keyof typeof DEMO_VIEWS

export interface ExerciseDemo {
  /** The exercise's slug in the library, which is also the file name under /exercises without the view or extension. */
  readonly slug: string
  /** The views that have been rendered. The first is shown to begin with. */
  readonly views: ReadonlyArray<DemoView>
  /** How to do the movement, one step per line. */
  readonly cues: ReadonlyArray<string>
}

/**
 * Rendered demonstrations, made with tools/blender. To add one, render it to
 * public/exercises/<slug>.mp4 and .webp (the slug is in src/domain/catalog.ts) and list it here.
 * The muscles shown beside it come from the library entry.
 */
const DEMOS: ReadonlyArray<ExerciseDemo> = [
  {
    slug: "cable-upright-row",
    views: ["back"],
    cues: [
      "Face a low pulley holding the bar in front of your thighs with an overhand grip.",
      "Lead with your elbows, raising toward your lower chest while keeping your torso still.",
      "Lower slowly while keeping the cable tight.",
    ],
  },
  {
    slug: "leg-extension",
    views: ["front"],
    cues: [
      "Sit with your back supported, knees at the seat edge and roller against your lower shins.",
      "Straighten your knees while keeping your hips down and holding the handles.",
      "Lower slowly without swinging or lifting your torso.",
    ],
  },
  {
    slug: "smith-machine-incline-press",
    views: ["front"],
    cues: [
      "Set an inclined bench beneath the Smith bar with your feet planted and back supported.",
      "Lower the guided bar to your upper chest under control.",
      "Press along the rails while keeping your hips on the bench.",
    ],
  },
  {
    slug: "smith-machine-bench-press",
    views: ["front"],
    cues: [
      "Set a flat bench beneath the Smith bar, plant your feet and draw your shoulder blades back.",
      "Lower the guided bar to your chest with your wrists above your elbows.",
      "Press up along the rails while keeping your hips supported.",
    ],
  },
  {
    slug: "stiff-leg-deadlift",
    views: ["front"],
    cues: [
      "Stand holding the bar in front of your thighs with knees almost straight.",
      "Hinge at your hips, keeping your arms straight and the bar close to your legs.",
      "Stop within your hamstring range, then stand without rounding or leaning back.",
    ],
  },
  {
    slug: "dumbbell-floor-press",
    views: ["front"],
    cues: [
      "Lie on a mat with knees bent and feet planted, holding dumbbells above your chest.",
      "Lower until your upper arms gently meet the floor with wrists above your elbows.",
      "Press up without bouncing your arms or lifting your hips.",
    ],
  },
  {
    slug: "floor-press",
    views: ["front"],
    cues: [
      "Lie on a mat with knees bent and feet planted, holding the bar above your chest.",
      "Lower until your upper arms gently meet the floor, keeping your wrists above your elbows.",
      "Press up without bouncing your arms or lifting your hips.",
    ],
  },
  {
    slug: "cable-curl",
    views: ["back"],
    cues: [
      "Face a low cable pulley and hold the bar with palms up and elbows beside your torso.",
      "Curl the handle without swinging or lifting your upper arms.",
      "Lower under control while keeping tension on the cable.",
    ],
  },
  {
    slug: "dumbbell-upright-row",
    views: ["front"],
    cues: [
      "Stand tall with dumbbells in front of your thighs and palms facing you.",
      "Lead with your elbows, raising the weights toward your lower chest with your torso steady.",
      "Lower slowly without swinging or shrugging.",
    ],
  },
  {
    slug: "upright-row",
    views: ["front"],
    cues: [
      "Stand tall with an overhand grip on the bar in front of your thighs.",
      "Lead with your elbows, raising the bar toward your lower chest without shrugging or swinging.",
      "Lower slowly, keeping the load in front of your torso.",
    ],
  },
  {
    slug: "incline-dumbbell-curl",
    views: ["front"],
    cues: [
      "Lie against an inclined bench with your feet planted and arms hanging down.",
      "Curl the dumbbells while keeping your upper arms still and back supported.",
      "Lower slowly to a full stretch without swinging.",
    ],
  },
  {
    slug: "underhand-barbell-row",
    views: ["back"],
    cues: [
      "Hinge with soft knees and take a shoulder-width underhand grip on the bar.",
      "Pull toward your lower ribs while keeping your torso steady.",
      "Lower under control until your arms extend without rounding your back.",
    ],
  },
  {
    slug: "zottman-curl",
    views: ["front"],
    cues: [
      "Curl both dumbbells with your palms facing up and upper arms steady.",
      "At the top, rotate your palms downward and lower the weights slowly.",
      "Turn your palms forward again near the bottom before the next repetition.",
    ],
  },
  {
    slug: "cross-body-hammer-curl",
    views: ["front"],
    cues: [
      "Stand tall holding dumbbells with your palms facing inward.",
      "Curl one weight diagonally across your chest while keeping your upper arm steady.",
      "Lower under control, then repeat on the other side without swinging.",
    ],
  },
  {
    slug: "dumbbell-romanian-deadlift",
    views: ["front"],
    cues: [
      "Stand with dumbbells in front of your thighs and a small bend in your knees.",
      "Push your hips back, lowering the weights close to your legs with your arms straight.",
      "Drive your hips forward to stand tall without leaning back.",
    ],
  },
  {
    slug: "reverse-fly",
    views: ["back"],
    cues: [
      "Hinge at your hips with soft knees and let the dumbbells hang below your shoulders.",
      "Sweep your arms out to the sides with a small elbow bend, keeping your torso steady.",
      "Lower under control without shrugging or swinging.",
    ],
  },
  {
    slug: "reverse-curl",
    views: ["front"],
    cues: [
      "Stand tall holding the bar with an overhand grip and elbows at your sides.",
      "Curl without swinging, keeping your wrists steady.",
      "Lower under control while keeping the bar clear of your thighs.",
    ],
  },
  {
    slug: "dumbbell-calf-raise",
    views: ["back"],
    cues: [
      "Hold dumbbells at your sides with the balls of your feet supported on a step.",
      "Raise your heels while keeping your knees steady and torso upright.",
      "Lower slowly without bouncing, keeping your forefeet supported.",
    ],
  },
  {
    slug: "bodyweight-squat",
    views: ["front"],
    cues: [
      "Stand with feet slightly wider than your hips and toes turned out, reaching forward for balance.",
      "Sit your hips down and back with your knees tracking over your toes.",
      "Push through your whole foot to stand without lifting your heels.",
    ],
  },
  {
    slug: "barbell-front-raise",
    views: ["front"],
    cues: [
      "Stand tall holding the bar in front of your thighs with an overhand grip.",
      "Raise forward to shoulder height with a small, steady elbow bend.",
      "Lower under control without swinging or leaning back.",
    ],
  },
  {
    slug: "barbell-curl",
    views: ["front"],
    cues: [
      "Stand tall holding the bar with palms forward and elbows beside your torso.",
      "Curl toward your shoulders without swinging or driving your elbows forward.",
      "Lower under control while keeping the bar clear of your thighs.",
    ],
  },
  {
    slug: "standing-dumbbell-shoulder-press",
    views: ["front"],
    cues: [
      "Stand with your feet planted and brace your trunk, holding dumbbells above your shoulders.",
      "Press overhead without using your legs or leaning back.",
      "Lower under control with your wrists above your elbows.",
    ],
  },
  {
    slug: "hanging-leg-raise",
    views: ["front"],
    cues: [
      "Hang from the bar with your shoulders engaged and legs together.",
      "Raise your legs toward horizontal with soft knees, curling your pelvis slightly.",
      "Lower under control without swinging.",
    ],
  },
  {
    slug: "front-raise",
    views: ["front"],
    cues: [
      "Stand tall with dumbbells in front of your thighs and a small elbow bend.",
      "Raise the weights forward to shoulder height without swinging your torso.",
      "Lower slowly, keeping your shoulders down.",
    ],
  },
  {
    slug: "alternating-dumbbell-curl",
    views: ["front"],
    cues: [
      "Stand tall with dumbbells at your sides and palms facing forward.",
      "Curl one weight while keeping your upper arm still, then lower under control.",
      "Repeat with the other arm without swinging your torso.",
    ],
  },
  {
    slug: "hammer-curl",
    views: ["front"],
    cues: [
      "Stand tall holding dumbbells with your palms facing each other.",
      "Curl the weights without swinging or moving your upper arms forward.",
      "Lower under control while keeping the neutral grip.",
    ],
  },
  {
    slug: "close-grip-bench-press",
    views: ["front"],
    cues: [
      "Lie on a flat bench with feet planted and take an even grip near shoulder width.",
      "Lower to your chest with elbows close to your torso and wrists stacked over them.",
      "Press over your shoulders while keeping your hips supported.",
    ],
  },
  {
    slug: "paused-bench-press",
    views: ["front"],
    cues: [
      "Lie on a flat bench with your feet planted and shoulder blades drawn back.",
      "Lower the bar to your chest and pause without bouncing or relaxing your brace.",
      "Press over your shoulders while keeping your hips supported.",
    ],
  },
  {
    slug: "wide-grip-bench-press",
    views: ["front"],
    cues: [
      "Lie on a flat bench with your feet planted and take a wide, even grip.",
      "Lower the bar to your chest under control with your wrists above your elbows.",
      "Press over your shoulders while keeping your hips on the bench.",
    ],
  },
  {
    slug: "seated-barbell-press",
    views: ["front"],
    cues: [
      "Sit against an upright bench with your feet planted and the bar at your upper chest.",
      "Press past your face and finish with the bar overhead.",
      "Lower under control while keeping your back against the pad.",
    ],
  },
  {
    slug: "decline-dumbbell-press",
    views: ["front"],
    cues: [
      "Secure your feet beneath the ankle pads and lie back with dumbbells beside your chest.",
      "Press the weights up over your shoulders while keeping your back supported.",
      "Lower under control without bouncing or lifting your hips.",
    ],
  },
  {
    slug: "decline-bench-press",
    views: ["front"],
    cues: [
      "Secure your feet beneath the ankle pads and lie back on the declined bench.",
      "Lower the bar to your chest under control, keeping your wrists above your elbows.",
      "Press up over your shoulders without lifting your hips from the pad.",
    ],
  },
  {
    slug: "dumbbell-bench-press",
    views: ["front"],
    cues: [
      "Lie on a flat bench with your feet planted and dumbbells beside your chest.",
      "Press the weights up over your shoulders while keeping your back supported.",
      "Lower under control with your wrists above your elbows.",
    ],
  },
  {
    slug: "incline-bench-press",
    views: ["front"],
    cues: [
      "Lie against a gently inclined bench with your feet planted and shoulder blades drawn back.",
      "Lower the bar to your upper chest without bouncing.",
      "Press up over your shoulders while keeping your hips on the bench.",
    ],
  },
  {
    slug: "standing-calf-raise",
    views: ["back"],
    cues: [
      "Set the pads over your shoulders and place the balls of your feet on the step.",
      "Raise your heels as high as you can without bending your knees or bouncing.",
      "Lower your heels slowly while keeping the forefoot supported.",
    ],
  },
  ...["leg-curl", "lying-leg-curl"].map((slug): ExerciseDemo => ({
    slug,
    views: ["back"],
    cues: [
      "Lie face down with the roller behind your lower legs and hold the handles.",
      "Curl your heels toward your hips while keeping your hips against the pad.",
      "Lower slowly without lifting your torso.",
    ],
  })),
  {
    slug: "bulgarian-split-squat",
    views: ["front"],
    cues: [
      "Rest the top of your rear foot on a bench and plant your front foot firmly.",
      "Lower your hips until the front thigh is about level, keeping the knee aligned with your foot.",
      "Push through the front foot to stand. Repeat on the other side.",
    ],
  },
  {
    slug: "leg-press",
    views: ["front"],
    cues: [
      "Sit with your back supported, feet flat on the platform and hands on the handles.",
      "Press the platform away without locking your knees.",
      "Lower under control, keeping your hips and back against the pads.",
    ],
  },
  {
    slug: "face-pull",
    views: ["back"],
    cues: [
      "Stand facing a high cable with a rope attachment and brace your torso.",
      "Pull the rope toward your forehead, separating your hands and keeping your elbows high.",
      "Extend your arms under control without leaning back.",
    ],
  },
  {
    slug: "triceps-pushdown",
    views: ["back"],
    cues: [
      "Take an overhand grip on the cable bar and keep your upper arms close to your sides.",
      "Straighten your elbows, pressing the bar down in front of your thighs.",
      "Return under control while keeping your upper arms steady.",
    ],
  },
  {
    slug: "hanging-knee-raise",
    views: ["front"],
    cues: [
      "Hang from the bar with your legs together and shoulders engaged.",
      "Raise your knees toward your chest, gently curling your pelvis up.",
      "Lower under control without swinging.",
    ],
  },
  {
    slug: "seated-cable-row",
    views: ["back"],
    cues: [
      "Sit tall with your feet braced against the platform and knees slightly bent.",
      "Pull the handle toward your lower ribs, keeping your torso steady.",
      "Extend your arms under control without rounding your back.",
    ],
  },
  {
    slug: "lat-pulldown",
    views: ["back"],
    cues: [
      "Sit with your thighs secured beneath the pad and take an overhand grip on the bar.",
      "Pull toward your upper chest, driving your elbows down without swinging your torso.",
      "Let your arms extend overhead under control.",
    ],
  },
  {
    slug: "dumbbell-shoulder-press",
    views: ["front"],
    cues: [
      "Sit against an upright bench with your feet planted and dumbbells beside your shoulders.",
      "Press overhead while keeping your back against the pad.",
      "Lower under control without bouncing or arching away from the bench.",
    ],
  },
  {
    slug: "lateral-raise",
    views: ["front"],
    cues: [
      "Stand tall with dumbbells at your sides and a small bend in your elbows.",
      "Raise your arms out to the sides until they are about shoulder height.",
      "Lower slowly without swinging your torso or shrugging the weights up.",
    ],
  },
  {
    slug: "incline-dumbbell-press",
    views: ["front"],
    cues: [
      "Lie against a gently inclined bench with your feet planted and dumbbells beside your upper chest.",
      "Press the dumbbells up over your shoulders, keeping your back supported.",
      "Lower slowly with your wrists above your elbows.",
    ],
  },
  {
    slug: "romanian-deadlift",
    views: ["front", "back"],
    cues: [
      "Start standing with the bar in front of your thighs and a small bend in your knees.",
      "Push your hips back, keeping the bar close and your back steady as you lower.",
      "Drive your hips forward to stand tall without leaning back.",
    ],
  },
  {
    slug: "overhead-press",
    views: ["front"],
    cues: [
      "Stand with your feet planted and brace your trunk, holding the bar at your upper chest.",
      "Press past your face and finish with the bar overhead, keeping your legs still.",
      "Lower the bar under control to the starting position.",
    ],
  },
  {
    slug: "barbell-row",
    views: ["back"],
    cues: [
      "Hinge at your hips with soft knees and keep your torso steady.",
      "Pull the bar toward your lower ribs, driving your elbows behind you.",
      "Lower under control until your arms are extended.",
    ],
  },
  {
    slug: "bench-press",
    views: ["front", "muscles"],
    cues: [
      "Lie on the bench with your feet planted and your shoulder blades drawn back.",
      "Lower the bar to your chest with your wrists above your elbows.",
      "Press up over your shoulders, keeping your hips on the bench.",
    ],
  },
  {
    slug: "dumbbell-curl",
    views: ["front", "muscles"],
    cues: [
      "Stand tall with your elbows pinned to your sides.",
      "Curl both dumbbells up without swinging your body.",
      "Squeeze at the top, then lower slowly until your arms are straight.",
    ],
  },
  {
    slug: "squat",
    views: ["front", "back", "muscles"],
    cues: [
      "Set the bar across your upper back, feet a little wider than your hips with toes turned out.",
      "Sit your hips back and down, knees tracking over your toes, until your thighs are level.",
      "Drive up through your whole foot, keeping your chest up.",
    ],
  },
  {
    slug: "deadlift",
    views: ["front", "back", "muscles"],
    cues: [
      "Set your feet about hip-width apart and grip the bar just outside your legs.",
      "Brace, keep your arms straight, and push through your feet as your hips and shoulders rise.",
      "Stand tall, then hinge back and bend your knees to return the bar close to your legs to the floor.",
    ],
  },
]

export const demoFor = (slug: string): ExerciseDemo | null => DEMOS.find((demo) => demo.slug === slug) ?? null

export const RENDERED_SLUGS: ReadonlyArray<string> = DEMOS.map((demo) => demo.slug)

/** Where a demonstration's video and poster image are served from, without the extension. */
export const demoFile = (demo: ExerciseDemo, view: DemoView): string => `/exercises/${demo.slug}${DEMO_VIEWS[view]}`

# Animation and motion
Use when adding or changing animations, transitions or other movement on screen.

- Give each movement a job: showing where something came from, what changed or that work is going on. Leave out movement that only delays the user.
- Keep interface transitions short, usually a few hundred milliseconds at most, and never make the user wait for one before they can act.
- Animate position, scale and opacity where you can. Animating width, height or layout position is more likely to stutter.
- Respect the system's reduce motion setting (on the web, the prefers-reduced-motion media query): remove large movement and keep the meaning with a fade or no animation.
- Avoid flashing, and give a way to pause anything that moves or loops for a long time.
- Make sure an interrupted animation ends in the right state, for example when a panel is closed while still opening.
- Do not rely on an animation finishing to save data or change state.
- Stop loops, timers and frame callbacks when the element is hidden or removed.
- Reuse the durations and easing the project already has, and use an animation library only if the project already includes it.

You cannot see the result, so describe in your summary what should move, when and how fast, so the user can judge it.

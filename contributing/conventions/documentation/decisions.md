# Decisions

- Write each decision in a file of its own under its topic directory, such as `contributing/decisions/claiming/`, and list it in that topic's section of the [index of decisions](../../decisions.md); add a topic only when none fits.
- Write in it the chosen design, the alternatives it weighs, their measured costs, and the other projects that chose an alternative.
- Mention another project only when its design is an alternative that the decision weighs, and name it as the [comparison conventions](comparison.md) describe.
- Add readable examples where they make the designs easier to compare, such as the SQL of each design.
- Record the ratios and counts that a decision relies on rather than absolute times.
- Link a decision from the contract of its design in contributing/architecture/, and keep there only that design and a reason of one clause; do not link contributing/decisions/ back to contributing/architecture/.
- In a comment beside the code of a decision, state its reason, with a measurement only when the reason rests on it.

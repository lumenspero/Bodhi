import * as THREE from 'three';
import { setDissolve } from '../fx/dissolve';
import type { ChoiceItem, NumberItem, TuningItem } from './tuning';

/**
 * Debug check of the dissolve on the parts as drawn in the game: pick a part (the body or a rigged
 * arm) and set how far it has dissolved. Switching part keeps each part's own amount.
 */
export function dissolveItems(
  parts: ReadonlyArray<{ name: string; root: THREE.Object3D }>,
): TuningItem[] {
  const amounts = parts.map(() => 0);
  let part = 0;
  const amount: NumberItem = {
    kind: 'number',
    id: 'dissolve.amount',
    label: 'Dissolve amount',
    value: 0,
    defaultValue: 0,
    min: 0,
    max: 1,
    step: 0.05,
    apply: (value) => {
      amounts[part] = value;
      const target = parts[part];
      if (target) setDissolve(target.root, value);
    },
  };
  const choice: ChoiceItem = {
    kind: 'choice',
    id: 'dissolve.part',
    label: 'Dissolve part',
    options: parts.map((p) => p.name),
    index: 0,
    defaultIndex: 0,
    apply: (index) => {
      part = index;
      amount.value = amounts[index] ?? 0;
    },
  };
  return [choice, amount];
}

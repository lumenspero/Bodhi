import type { BodhiArms } from '../actors/bodhi-arms';
import type { ActionItem } from './tuning';

/**
 * Debug buttons that play Bodhi's arm attacks (slam, swipe, ...), one per arm and attack, so each
 * can be watched in the game build. The laser and the throw need their own drivers and are not
 * listed here yet.
 */
export function attackItems(arms: BodhiArms): ActionItem[] {
  const items: ActionItem[] = [];
  for (const rig of arms.rigs) {
    for (const name of rig.actionNames) {
      items.push({
        kind: 'action',
        id: `attack.${rig.arm}.${name}`,
        label: `Arm ${rig.arm} ${name}`,
        run: () => {
          // Refused while another action runs or the arm is busy.
          arms.play(rig.arm, name);
          // if (!played) console.info(`attack refused: arm ${rig.arm} ${name}`);
        },
      });
    }
  }
  return items;
}

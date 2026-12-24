/** Number of Bodhi's arms (rigged long arms, public/models/bodhi_arm_k_rig.glb). */
export const ARM_COUNT = 5;

/** URL of Bodhi's rigged body (head bone, hurt clip). The arms load as rigs (BodhiArmRig). */
export function bodyUrl(baseUrl = '/models/'): string {
  return `${baseUrl}bodhi_body_rig.glb`;
}

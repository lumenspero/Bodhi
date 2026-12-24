import * as THREE from 'three';
import { BodhiBody } from '../actors/bodhi-body';
import { bodyUrl } from './figure-urls';

/**
 * Loads Bodhi's rigged body into the figure group: the body (named `body`) is shaded, dissolvable
 * and carries its face eye on a head anchor (BodhiBody). The arms are added separately as rigs
 * (BodhiArmRig), in the same figure space.
 */
export async function loadFigure(): Promise<{ figure: THREE.Group; body: BodhiBody }> {
  const body = await BodhiBody.load(bodyUrl());
  const figure = new THREE.Group();
  figure.name = 'bodhi';
  figure.add(body.root);
  return { figure, body };
}

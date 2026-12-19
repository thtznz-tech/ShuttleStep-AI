import type {
  CalibratedSample,
  CalibrationState,
  FootOrientation,
  ImuSample,
} from "@/types/badminton";

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

export type Quaternion = [number, number, number, number]; // [w, x, y, z]

export function createDefaultCalibration(): CalibrationState {
  return {
    leftOffsetPitchDeg: 0,
    leftOffsetRollDeg: 0,
    rightOffsetPitchDeg: 0,
    rightOffsetRollDeg: 0,
    leftQMountInv: [1, 0, 0, 0],
    rightQMountInv: [1, 0, 0, 0],
    calibratedAt: new Date(0).toISOString(),
  };
}

export function quatMultiply(a: Quaternion, b: Quaternion): Quaternion {
  const [w1, x1, y1, z1] = a;
  const [w2, x2, y2, z2] = b;
  return [
    w1 * w2 - x1 * x2 - y1 * y2 - z1 * z2,
    w1 * x2 + x1 * w2 + y1 * z2 - z1 * y2,
    w1 * y2 - x1 * z2 + y1 * w2 + z1 * x2,
    w1 * z2 + x1 * y2 - y1 * x2 + z1 * w2,
  ];
}

export function quatConjugate(q: Quaternion): Quaternion {
  return [q[0], -q[1], -q[2], -q[3]];
}

export function quatNormalize(q: Quaternion): Quaternion {
  const norm = Math.hypot(q[0], q[1], q[2], q[3]);
  if (norm < 1e-12) return [1, 0, 0, 0];
  return [q[0] / norm, q[1] / norm, q[2] / norm, q[3] / norm];
}

export function quatRotateVector(
  q: Quaternion,
  v: [number, number, number]
): [number, number, number] {
  const vq: Quaternion = [0, v[0], v[1], v[2]];
  const res = quatMultiply(quatMultiply(q, vq), quatConjugate(q));
  return [res[1], res[2], res[3]];
}

export function quatToEulerDeg(q: Quaternion): FootOrientation {
  const [w, x, y, z] = quatNormalize(q);
  // Roll (X-axis rotation)
  const sinrCosp = 2 * (w * x + y * z);
  const cosrCosp = 1 - 2 * (x * x + y * y);
  const rollDeg = Math.atan2(sinrCosp, cosrCosp) * RAD2DEG;

  // Pitch (Y-axis rotation; negated so +pitch = toe UP / heel strike)
  const sinp = 2 * (w * y - z * x);
  const pitchRad =
    Math.abs(sinp) >= 1 ? Math.sign(sinp) * (Math.PI / 2) : Math.asin(sinp);
  const pitchDeg = -pitchRad * RAD2DEG;

  // Yaw (Z-axis rotation)
  const sinyCosp = 2 * (w * z + x * y);
  const cosyCosp = 1 - 2 * (y * y + z * z);
  const yawDeg = Math.atan2(sinyCosp, cosyCosp) * RAD2DEG;

  return { pitchDeg, rollDeg, yawDeg };
}

/**
 * Generates body-frame gravity vector (g) for a shoe tilted by pitchDeg (+ = toe up)
 * and rollDeg (+ = right side tilted down / eversion).
 */
export function eulerToGravityBody(
  pitchDeg: number,
  rollDeg: number
): { axG: number; ayG: number; azG: number } {
  const p = pitchDeg * DEG2RAD;
  const r = rollDeg * DEG2RAD;
  // +pitch (toe up) projects +g onto +X (forward pointing uphill)
  const axG = Math.sin(p);
  const ayG = -Math.sin(r) * Math.cos(p);
  const azG = Math.cos(r) * Math.cos(p);
  return { axG, ayG, azG };
}

function gravityToOffsetEuler(axG: number, ayG: number, azG: number): {
  pitchDeg: number;
  rollDeg: number;
} {
  const norm = Math.hypot(axG, ayG, azG) || 1;
  const nx = axG / norm;
  const ny = ayG / norm;
  const nz = azG / norm;
  const pitchDeg = Math.asin(Math.max(-1, Math.min(1, nx))) * RAD2DEG;
  const rollDeg = Math.atan2(-ny, nz) * RAD2DEG;
  return { pitchDeg, rollDeg };
}

function eulerPitchRollToMountQuatInv(pitchDeg: number, rollDeg: number): Quaternion {
  const hp = (-pitchDeg * DEG2RAD) / 2;
  const hr = (-rollDeg * DEG2RAD) / 2;
  const qPitch: Quaternion = [Math.cos(hp), 0, Math.sin(hp), 0];
  const qRoll: Quaternion = [Math.cos(hr), Math.sin(hr), 0, 0];
  return quatNormalize(quatMultiply(qRoll, qPitch));
}

export function calibrateNeutralStance(
  leftSamples: ImuSample[],
  rightSamples: ImuSample[],
  prev: CalibrationState = createDefaultCalibration()
): CalibrationState {
  const next: CalibrationState = {
    ...prev,
    calibratedAt: new Date().toISOString(),
  };

  if (leftSamples.length >= 10) {
    let sx = 0;
    let sy = 0;
    let sz = 0;
    for (const s of leftSamples) {
      sx += s.axG;
      sy += s.ayG;
      sz += s.azG;
    }
    const { pitchDeg, rollDeg } = gravityToOffsetEuler(
      sx / leftSamples.length,
      sy / leftSamples.length,
      sz / leftSamples.length
    );
    next.leftOffsetPitchDeg = pitchDeg;
    next.leftOffsetRollDeg = rollDeg;
    next.leftQMountInv = eulerPitchRollToMountQuatInv(pitchDeg, rollDeg);
  }

  if (rightSamples.length >= 10) {
    let sx = 0;
    let sy = 0;
    let sz = 0;
    for (const s of rightSamples) {
      sx += s.axG;
      sy += s.ayG;
      sz += s.azG;
    }
    const { pitchDeg, rollDeg } = gravityToOffsetEuler(
      sx / rightSamples.length,
      sy / rightSamples.length,
      sz / rightSamples.length
    );
    next.rightOffsetPitchDeg = pitchDeg;
    next.rightOffsetRollDeg = rollDeg;
    next.rightQMountInv = eulerPitchRollToMountQuatInv(pitchDeg, rollDeg);
  }

  return next;
}

export class MadgwickAHRS {
  private q: Quaternion = [1, 0, 0, 0];
  private beta: number;

  constructor(beta = 0.08) {
    this.beta = beta;
  }

  reset(initial: Quaternion = [1, 0, 0, 0]): void {
    this.q = quatNormalize(initial);
  }

  getQuaternion(): Quaternion {
    return this.q;
  }

  update(
    axG: number,
    ayG: number,
    azG: number,
    gxDps: number,
    gyDps: number,
    gzDps: number,
    dtSec: number
  ): Quaternion {
    let [q1, q2, q3, q4] = this.q;
    const gx = gxDps * DEG2RAD;
    const gy = gyDps * DEG2RAD;
    const gz = gzDps * DEG2RAD;

    const aNorm = Math.hypot(axG, ayG, azG);

    // Rate of change of quaternion from gyroscope
    let qDot1 = 0.5 * (-q2 * gx - q3 * gy - q4 * gz);
    let qDot2 = 0.5 * (q1 * gx + q3 * gz - q4 * gy);
    let qDot3 = 0.5 * (q1 * gy - q2 * gz + q4 * gx);
    let qDot4 = 0.5 * (q1 * gz + q2 * gy - q3 * gx);

    // Only apply accelerometer feedback when close to 1g to avoid impact distortion
    if (aNorm > 0.35 && aNorm < 2.2) {
      const ax = axG / aNorm;
      const ay = ayG / aNorm;
      const az = azG / aNorm;

      const _2q1 = 2 * q1;
      const _2q2 = 2 * q2;
      const _2q3 = 2 * q3;
      const _2q4 = 2 * q4;
      const _4q1 = 4 * q1;
      const _4q2 = 4 * q2;
      const _4q3 = 4 * q3;
      const _8q2 = 8 * q2;
      const _8q3 = 8 * q3;
      const q1q1 = q1 * q1;
      const q2q2 = q2 * q2;
      const q3q3 = q3 * q3;
      const q4q4 = q4 * q4;

      let s1 = _4q1 * q3q3 + _2q3 * ax + _4q1 * q2q2 - _2q2 * ay;
      let s2 =
        _4q2 * q4q4 -
        _2q4 * ax +
        4 * q1q1 * q2 -
        _2q1 * ay -
        _4q2 +
        _8q2 * q2q2 +
        _8q2 * q3q3 +
        _4q2 * az;
      let s3 =
        4 * q1q1 * q3 +
        _2q1 * ax +
        _4q3 * q4q4 -
        _2q4 * ay -
        _4q3 +
        _8q3 * q2q2 +
        _8q3 * q3q3 +
        _4q3 * az;
      let s4 = 4 * q2q2 * q4 - _2q2 * ax + 4 * q3q3 * q4 - _2q3 * ay;

      const sNorm = Math.hypot(s1, s2, s3, s4);
      if (sNorm > 1e-12) {
        s1 /= sNorm;
        s2 /= sNorm;
        s3 /= sNorm;
        s4 /= sNorm;

        // Slightly stronger weight when near static 1g
        const gate = Math.max(0.25, 1 - Math.abs(aNorm - 1.0));
        const gain = this.beta * gate;
        qDot1 -= gain * s1;
        qDot2 -= gain * s2;
        qDot3 -= gain * s3;
        qDot4 -= gain * s4;
      }
    }

    q1 += qDot1 * dtSec;
    q2 += qDot2 * dtSec;
    q3 += qDot3 * dtSec;
    q4 += qDot4 * dtSec;

    this.q = quatNormalize([q1, q2, q3, q4]);
    return this.q;
  }
}

export function processFootSample(
  sample: ImuSample,
  cal: CalibrationState,
  ahrs: MadgwickAHRS,
  dtSec = 0.01
): CalibratedSample {
  const isLeft = sample.foot === "left";
  const offsetPitch = isLeft ? cal.leftOffsetPitchDeg : cal.rightOffsetPitchDeg;
  const offsetRoll = isLeft ? cal.leftOffsetRollDeg : cal.rightOffsetRollDeg;

  const qRaw = ahrs.update(
    sample.axG,
    sample.ayG,
    sample.azG,
    sample.gxDps,
    sample.gyDps,
    sample.gzDps,
    dtSec
  );

  // Extract raw gravity-based pitch/roll relative to calibrated stance for fast, drift-free foot contact angles
  const rawMag = Math.hypot(sample.axG, sample.ayG, sample.azG);
  const ahrsEuler = quatToEulerDeg(qRaw);

  let pitchDeg = ahrsEuler.pitchDeg - offsetPitch;
  let rollDeg = ahrsEuler.rollDeg - offsetRoll;

  // When resting/moderate acceleration, blend with exact calibrated gravity tilt so mounting pitch (e.g. 32 deg) zeros out cleanly
  if (rawMag > 0.6 && rawMag < 1.5) {
    const gEuler = gravityToOffsetEuler(sample.axG, sample.ayG, sample.azG);
    pitchDeg = gEuler.pitchDeg - offsetPitch;
    rollDeg = gEuler.rollDeg - offsetRoll;
  }

  // Gravity vector in body frame from AHRS
  const [qw, qx, qy, qz] = qRaw;
  const gravX = 2 * (qx * qz - qw * qy);
  const gravY = 2 * (qw * qx + qy * qz);
  const gravZ = qw * qw - qx * qx - qy * qy + qz * qz;

  const linAxG = sample.axG - gravX;
  const linAyG = sample.ayG - gravY;
  const linAzG = sample.azG - gravZ;

  const accMagG = Math.hypot(sample.axG, sample.ayG, sample.azG);
  const gyroMagDps = Math.hypot(sample.gxDps, sample.gyDps, sample.gzDps);

  return {
    ...sample,
    pitchDeg,
    rollDeg,
    yawDeg: ahrsEuler.yawDeg,
    linAxG,
    linAyG,
    linAzG,
    accMagG,
    gyroMagDps,
  };
}

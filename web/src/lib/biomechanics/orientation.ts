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
  private accWindow: number[] = [];
  private gyroWindow: Array<[number, number, number]> = [];
  private gyroBias: [number, number, number] = [0, 0, 0];
  private biasInitialized = false;
  private stationary = false;
  private stationaryHoldCount = 0;
  private smoothedPitch: number | null = null;
  private smoothedRoll: number | null = null;
  private yawZeroOffsetDeg = 0;

  constructor(beta = 0.08) {
    this.beta = beta;
  }

  reset(initial: Quaternion = [1, 0, 0, 0]): void {
    this.q = quatNormalize(initial);
    this.accWindow = [];
    this.gyroWindow = [];
    this.gyroBias = [0, 0, 0];
    this.biasInitialized = false;
    this.stationary = false;
    this.stationaryHoldCount = 0;
    this.smoothedPitch = null;
    this.smoothedRoll = null;
    this.yawZeroOffsetDeg = 0;
  }

  zeroYawReference(): void {
    this.yawZeroOffsetDeg = quatToEulerDeg(this.q).yawDeg;
  }

  getYawZeroOffsetDeg(): number {
    return this.yawZeroOffsetDeg;
  }

  isStationary(): boolean {
    return this.stationary;
  }

  getGyroBiasDps(): [number, number, number] {
    return this.gyroBias;
  }

  smoothStationaryAngles(rawPitchDeg: number, rawRollDeg: number): {
    pitchDeg: number;
    rollDeg: number;
  } {
    if (!this.stationary) {
      this.smoothedPitch = rawPitchDeg;
      this.smoothedRoll = rawRollDeg;
      return { pitchDeg: rawPitchDeg, rollDeg: rawRollDeg };
    }
    if (this.smoothedPitch === null || this.smoothedRoll === null) {
      this.smoothedPitch = rawPitchDeg;
      this.smoothedRoll = rawRollDeg;
    } else {
      const dp = rawPitchDeg - this.smoothedPitch;
      const dr = rawRollDeg - this.smoothedRoll;
      // Deadband tiny <0.12 deg thermal noise when stationary; smoothly track larger posture changes
      if (Math.abs(dp) > 0.12) {
        this.smoothedPitch += 0.25 * dp;
      }
      if (Math.abs(dr) > 0.12) {
        this.smoothedRoll += 0.25 * dr;
      }
    }
    return { pitchDeg: this.smoothedPitch, rollDeg: this.smoothedRoll };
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
    const aNorm = Math.hypot(axG, ayG, azG);

    // Maintain 0.5-second (50 samples @ 100Hz) sliding window for SHOE/ZUPT stationary & ZARU bias tracking
    this.accWindow.push(aNorm);
    this.gyroWindow.push([gxDps, gyDps, gzDps]);
    if (this.accWindow.length > 50) {
      this.accWindow.shift();
      this.gyroWindow.shift();
    }

    const winLen = this.accWindow.length;
    if (winLen >= 10) {
      const recentN = Math.min(25, winLen);
      let aMean = 0;
      let gxMean = 0;
      let gyMean = 0;
      let gzMean = 0;
      for (let i = winLen - recentN; i < winLen; i++) {
        aMean += this.accWindow[i];
        gxMean += this.gyroWindow[i][0];
        gyMean += this.gyroWindow[i][1];
        gzMean += this.gyroWindow[i][2];
      }
      aMean /= recentN;
      gxMean /= recentN;
      gyMean /= recentN;
      gzMean /= recentN;

      let aVar = 0;
      let gVar = 0;
      for (let i = winLen - recentN; i < winLen; i++) {
        const da = this.accWindow[i] - aMean;
        aVar += da * da;
        const dgx = this.gyroWindow[i][0] - gxMean;
        const dgy = this.gyroWindow[i][1] - gyMean;
        const dgz = this.gyroWindow[i][2] - gzMean;
        gVar += dgx * dgx + dgy * dgy + dgz * dgz;
      }
      const aStd = Math.sqrt(aVar / recentN);
      const gStd = Math.sqrt(gVar / recentN);

      const corrMeanMag = Math.hypot(
        gxMean - this.gyroBias[0],
        gyMean - this.gyroBias[1],
        gzMean - this.gyroBias[2]
      );

      // Low variance on both accel and gyro indicates the foot is physically stationary
      const lowVarianceQuiet =
        aMean > 0.45 &&
        aStd / Math.max(0.5, aMean) < 0.05 &&
        gStd < 5.0 &&
        (!this.biasInitialized || corrMeanMag < 15.0 || Math.hypot(gxMean, gyMean, gzMean) < 45.0);

      if (lowVarianceQuiet) {
        this.stationaryHoldCount++;
        this.stationary = true;
        // ZARU: Snap initial bias quickly once quiet, then continuously adapt after 0.5s hold for thermal drift
        if (
          !this.biasInitialized ||
          Math.hypot(
            gxMean - this.gyroBias[0],
            gyMean - this.gyroBias[1],
            gzMean - this.gyroBias[2]
          ) > 8.0
        ) {
          this.gyroBias = [gxMean, gyMean, gzMean];
          this.biasInitialized = true;
          this.zeroYawReference();
        } else if (this.stationaryHoldCount >= 25) {
          this.gyroBias = [
            0.94 * this.gyroBias[0] + 0.06 * gxMean,
            0.94 * this.gyroBias[1] + 0.06 * gyMean,
            0.94 * this.gyroBias[2] + 0.06 * gzMean,
          ];
        }
      } else {
        this.stationaryHoldCount = 0;
        this.stationary = false;
      }
    }

    const corrGxDps = this.stationary ? 0 : gxDps - this.gyroBias[0];
    const corrGyDps = this.stationary ? 0 : gyDps - this.gyroBias[1];
    const corrGzDps = this.stationary ? 0 : gzDps - this.gyroBias[2];

    let [q1, q2, q3, q4] = this.q;
    const gx = corrGxDps * DEG2RAD;
    const gy = corrGyDps * DEG2RAD;
    const gz = corrGzDps * DEG2RAD;

    // Rate of change of quaternion from bias-corrected gyroscope (0 when stationary -> zero yaw/angle drift!)
    let qDot1 = 0.5 * (-q2 * gx - q3 * gy - q4 * gz);
    let qDot2 = 0.5 * (q1 * gx + q3 * gz - q4 * gy);
    let qDot3 = 0.5 * (q1 * gy - q2 * gz + q4 * gx);
    let qDot4 = 0.5 * (q1 * gz + q2 * gy - q3 * gx);

    // Apply gravity feedback whenever non-zero and either near 1g OR stationary (never shut off permanently!)
    if (aNorm > 0.35 && (aNorm < 2.4 || this.stationary)) {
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

        const gate = this.stationary
          ? 1.0
          : Math.max(0.25, 1 - Math.min(0.75, Math.abs(aNorm - 1.0)));
        const gain = (this.stationary ? Math.max(this.beta, 0.25) : this.beta) * gate;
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

  const isStationary = ahrs.isStationary();
  const [bx, by, bz] = ahrs.getGyroBiasDps();
  const corrGx = isStationary ? 0 : sample.gxDps - bx;
  const corrGy = isStationary ? 0 : sample.gyDps - by;
  const corrGz = isStationary ? 0 : sample.gzDps - bz;

  // Extract gravity-based pitch/roll relative to calibrated stance for drift-free foot contact angles
  const rawMag = Math.hypot(sample.axG, sample.ayG, sample.azG);
  const ahrsEuler = quatToEulerDeg(qRaw);

  let pitchDeg = ahrsEuler.pitchDeg - offsetPitch;
  let rollDeg = ahrsEuler.rollDeg - offsetRoll;

  if ((rawMag > 0.6 && rawMag < 1.5) || isStationary) {
    const gEuler = gravityToOffsetEuler(sample.axG, sample.ayG, sample.azG);
    const smoothed = ahrs.smoothStationaryAngles(
      gEuler.pitchDeg - offsetPitch,
      gEuler.rollDeg - offsetRoll
    );
    pitchDeg = smoothed.pitchDeg;
    rollDeg = smoothed.rollDeg;
  }

  // Gravity vector in body frame from AHRS
  const [qw, qx, qy, qz] = qRaw;
  const gravX = 2 * (qx * qz - qw * qy);
  const gravY = 2 * (qw * qx + qy * qz);
  const gravZ = qw * qw - qx * qx - qy * qy + qz * qz;

  const linAxG = sample.axG - gravX;
  const linAyG = sample.ayG - gravY;
  const linAzG = sample.azG - gravZ;

  const accMagG = rawMag;
  const gyroMagDps = Math.hypot(corrGx, corrGy, corrGz);
  const yawDeg = ahrsEuler.yawDeg - ahrs.getYawZeroOffsetDeg();

  return {
    ...sample,
    gxDps: corrGx,
    gyDps: corrGy,
    gzDps: corrGz,
    pitchDeg,
    rollDeg,
    yawDeg,
    linAxG,
    linAyG,
    linAzG,
    accMagG,
    gyroMagDps,
    isStationary,
  };
}

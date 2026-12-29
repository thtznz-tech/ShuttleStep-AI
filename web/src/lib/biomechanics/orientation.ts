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
 * and rollDeg (+ = right edge tilted down / lateral inversion on right foot).
 * Right-handed MPU6050 frame: +X toe, +Y left, +Z up (az = +1g flat).
 */
export function eulerToGravityBody(
  pitchDeg: number,
  rollDeg: number
): { axG: number; ayG: number; azG: number } {
  const p = pitchDeg * DEG2RAD;
  const r = rollDeg * DEG2RAD;
  // +pitch (toe up) lifts +X uphill -> +axG; +roll (right edge down) lifts +Y (left edge) uphill -> +ayG
  const axG = Math.sin(p);
  const ayG = Math.sin(r) * Math.cos(p);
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
  const rollDeg = Math.atan2(ny, nz) * RAD2DEG;
  return { pitchDeg, rollDeg };
}

/**
 * Exact zero-yaw quaternion q = q_y(-pitch) * q_x(+roll) whose body-frame gravity
 * vector q* * [0, 0, 1] * q equals (axG, ayG, azG) / norm.
 */
function gravityToZeroYawQuat(axG: number, ayG: number, azG: number): Quaternion {
  const { pitchDeg, rollDeg } = gravityToOffsetEuler(axG, ayG, azG);
  const hp = (pitchDeg * DEG2RAD) / 2;
  const hr = (rollDeg * DEG2RAD) / 2;
  const cp = Math.cos(hp);
  const sp = Math.sin(hp);
  const cr = Math.cos(hr);
  const sr = Math.sin(hr);
  return quatNormalize([cp * cr, cp * sr, -sp * cr, sp * sr]);
}

function wrapAngleDeg180(deg: number): number {
  let d = ((deg + 180) % 360 + 360) % 360 - 180;
  if (d === -180) d = 180;
  return d;
}

function eulerPitchRollToMountQuatInv(pitchDeg: number, rollDeg: number): Quaternion {
  const hp = (pitchDeg * DEG2RAD) / 2;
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
  private attitudeInitialized = false;
  private startupSampleCount = 0;
  private beta: number;
  private accVecWindow: Array<[number, number, number]> = [];
  private accNormWindow: number[] = [];
  private gyroWindow: Array<[number, number, number]> = [];
  private gyroBias: [number, number, number] = [0, 0, 0];
  private biasInitialized = false;
  private stationary = false;
  private stationaryHoldCount = 0;
  private smoothedPitch: number | null = null;
  private smoothedRoll: number | null = null;
  private smoothedAccMagG = 1.0;
  private yawZeroOffsetDeg = 0;

  constructor(beta = 0.08) {
    this.beta = beta;
  }

  reset(initial?: Quaternion): void {
    if (initial) {
      this.q = quatNormalize(initial);
      this.attitudeInitialized = true;
    } else {
      this.q = [1, 0, 0, 0];
      this.attitudeInitialized = false;
    }
    this.startupSampleCount = 0;
    this.accVecWindow = [];
    this.accNormWindow = [];
    this.gyroWindow = [];
    this.gyroBias = [0, 0, 0];
    this.biasInitialized = false;
    this.stationary = false;
    this.stationaryHoldCount = 0;
    this.smoothedPitch = null;
    this.smoothedRoll = null;
    this.smoothedAccMagG = 1.0;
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
      // Deadband <0.35 deg noise when stationary; smoothly track deliberate posture shifts
      if (Math.abs(dp) > 0.35) {
        this.smoothedPitch += 0.12 * dp;
      }
      if (Math.abs(dr) > 0.35) {
        this.smoothedRoll += 0.12 * dr;
      }
    }
    return { pitchDeg: this.smoothedPitch, rollDeg: this.smoothedRoll };
  }

  stabilizeAccMag(rawMagG: number): number {
    if (!this.stationary) {
      this.smoothedAccMagG = rawMagG;
      return rawMagG;
    }
    // Deadband stationary RF/EMI ripple around 1.00g so live waveforms stay calm on screen
    if (Math.abs(rawMagG - 1.0) < 0.18) {
      this.smoothedAccMagG = 0.92 * this.smoothedAccMagG + 0.08 * 1.0;
      if (Math.abs(this.smoothedAccMagG - 1.0) < 0.012) {
        return 1.0;
      }
      return this.smoothedAccMagG;
    }
    this.smoothedAccMagG = 0.85 * this.smoothedAccMagG + 0.15 * rawMagG;
    return this.smoothedAccMagG;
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
    this.startupSampleCount++;

    // 1. Instant attitude initialization on Sample #0..#3 (re-snaps at Sample #3 once median3 settles!)
    if (
      (!this.attitudeInitialized && aNorm > 0.35) ||
      (this.startupSampleCount === 3 && Math.abs(aNorm - 1.0) < 0.22)
    ) {
      this.q = gravityToZeroYawQuat(axG, ayG, azG);
      this.attitudeInitialized = true;
      this.yawZeroOffsetDeg = quatToEulerDeg(this.q).yawDeg;
    }

    this.accVecWindow.push([axG, ayG, azG]);
    this.accNormWindow.push(aNorm);
    this.gyroWindow.push([gxDps, gyDps, gzDps]);
    if (this.accNormWindow.length > 40) {
      this.accVecWindow.shift();
      this.accNormWindow.shift();
      this.gyroWindow.shift();
    }

    // 2. Coherent-Excursion & Half-Window Differential SHOE/ZUPT Stationary Detector
    // Works reliably even under +/-150 dps uncalibrated gyro bias, 20Hz RF ripple, and 33Hz zero-mean EMI chatter!
    const winLen = this.accNormWindow.length;
    if (winLen >= 8) {
      const recentN = Math.min(24, winLen);
      const start = winLen - recentN;
      const half = Math.floor(recentN / 2);

      let ax1 = 0, ay1 = 0, az1 = 0, gx1 = 0, gy1 = 0, gz1 = 0;
      let ax2 = 0, ay2 = 0, az2 = 0, gx2 = 0, gy2 = 0, gz2 = 0;
      let maxRecentANorm = 0;
      let minRecentANorm = Infinity;

      for (let i = 0; i < recentN; i++) {
        const idx = start + i;
        const av = this.accVecWindow[idx];
        const gv = this.gyroWindow[idx];
        const an = this.accNormWindow[idx];
        if (an > maxRecentANorm) maxRecentANorm = an;
        if (an < minRecentANorm) minRecentANorm = an;

        if (i < half) {
          ax1 += av[0]; ay1 += av[1]; az1 += av[2];
          gx1 += gv[0]; gy1 += gv[1]; gz1 += gv[2];
        } else {
          ax2 += av[0]; ay2 += av[1]; az2 += av[2];
          gx2 += gv[0]; gy2 += gv[1]; gz2 += gv[2];
        }
      }

      const n1 = Math.max(1, half);
      const n2 = Math.max(1, recentN - half);
      ax1 /= n1; ay1 /= n1; az1 /= n1; gx1 /= n1; gy1 /= n1; gz1 /= n1;
      ax2 /= n2; ay2 /= n2; az2 /= n2; gx2 /= n2; gy2 /= n2; gz2 /= n2;

      const axMean = 0.5 * (ax1 + ax2);
      const ayMean = 0.5 * (ay1 + ay2);
      const azMean = 0.5 * (az1 + az2);
      const meanVecNorm = Math.hypot(axMean, ayMean, azMean);

      const gxMean = 0.5 * (gx1 + gx2);
      const gyMean = 0.5 * (gy1 + gy2);
      const gzMean = 0.5 * (gz1 + gz2);

      // Angle between first-half and second-half mean gravity vectors (cancels zero-mean 20-35Hz RF/EMI ripple!)
      const norm1 = Math.hypot(ax1, ay1, az1) || 1;
      const norm2 = Math.hypot(ax2, ay2, az2) || 1;
      const cosTiltChange = Math.max(
        -1,
        Math.min(1, (ax1 * ax2 + ay1 * ay2 + az1 * az2) / (norm1 * norm2))
      );
      const tiltChangeDeg = Math.acos(cosTiltChange) * RAD2DEG;

      // Differential gyro drift between halves (cancels any constant gyro bias, even +/-150 dps!)
      const gyroHalfDiffDps = Math.hypot(gx2 - gx1, gy2 - gy1, gz2 - gz1);

      const corrMeanMag = Math.hypot(
        gxMean - this.gyroBias[0],
        gyMean - this.gyroBias[1],
        gzMean - this.gyroBias[2]
      );

      // Check current instantaneous deviation from reference bias & 1g so real sudden takeoff unlocks immediately
      const refBx = this.biasInitialized ? this.gyroBias[0] : gxMean;
      const refBy = this.biasInitialized ? this.gyroBias[1] : gyMean;
      const refBz = this.biasInitialized ? this.gyroBias[2] : gzMean;
      const instDynG = Math.abs(aNorm - 1.0);
      const instCorrGyro = Math.hypot(
        gxDps - refBx,
        gyDps - refBy,
        gzDps - refBz
      );

      // Coherent stationary condition:
      // Mean vector sits on 1.0g, gravity direction hasn't tilted (<3.2 deg), mean angular rate is steady,
      // AND current instantaneous sample has no coherent takeoff/impact (>0.32g or >26 dps unlocks immediately!)
      const isCoherentlyStill =
        meanVecNorm >= 0.84 &&
        meanVecNorm <= 1.18 &&
        tiltChangeDeg < 3.2 &&
        gyroHalfDiffDps < 14.0 &&
        (!this.biasInitialized || corrMeanMag < 16.0 || gyroHalfDiffDps < 6.5) &&
        instDynG < 0.32 &&
        instCorrGyro < 26.0;

      if (isCoherentlyStill) {
        this.stationaryHoldCount++;
        this.stationary = true;
        if (!this.biasInitialized || corrMeanMag > 6.5) {
          this.gyroBias = [gxMean, gyMean, gzMean];
          this.biasInitialized = true;
        } else {
          this.gyroBias = [
            0.92 * this.gyroBias[0] + 0.08 * gxMean,
            0.92 * this.gyroBias[1] + 0.08 * gyMean,
            0.92 * this.gyroBias[2] + 0.08 * gzMean,
          ];
        }

        // Gently align q to the averaged stationary gravity vector ONLY if off by >1.4 deg;
        // otherwise freeze q completely so Pitch, Roll, and Yaw have strictly 0.000 deg drift!
        const [qw, qx, qy, qz] = this.q;
        const predGx = 2 * (qx * qz - qw * qy);
        const predGy = 2 * (qw * qx + qy * qz);
        const predGz = qw * qw - qx * qx - qy * qy + qz * qz;
        const ux = axMean / meanVecNorm;
        const uy = ayMean / meanVecNorm;
        const uz = azMean / meanVecNorm;
        const errCos = Math.max(-1, Math.min(1, predGx * ux + predGy * uy + predGz * uz));
        const errDeg = Math.acos(errCos) * RAD2DEG;
        if (errDeg > 1.4) {
          // Shortest-arc pure tilt correction in body frame (zero yaw twist!)
          const cx = predGy * uz - predGz * uy;
          const cy = predGz * ux - predGx * uz;
          const cz = predGx * uy - predGy * ux;
          const cNorm = Math.hypot(cx, cy, cz);
          if (cNorm > 1e-9) {
            const stepRad = Math.min(errDeg * DEG2RAD * 0.25, 0.08);
            const halfAng = -0.5 * stepRad;
            const s = Math.sin(halfAng) / cNorm;
            const dq: Quaternion = [Math.cos(halfAng), cx * s, cy * s, cz * s];
            this.q = quatNormalize(quatMultiply(this.q, dq));
          }
        }
        return this.q;
      } else {
        this.stationaryHoldCount = 0;
        this.stationary = false;
      }
    } else if (Math.abs(aNorm - 1.0) < 0.18) {
      // During initial 0..7 samples at 1g rest, hold stationary lock so startup bias doesn't spin q
      this.stationary = true;
      return this.q;
    }

    const corrGxDps = gxDps - this.gyroBias[0];
    const corrGyDps = gyDps - this.gyroBias[1];
    const corrGzDps = gzDps - this.gyroBias[2];

    let [q1, q2, q3, q4] = this.q;
    const gx = corrGxDps * DEG2RAD;
    const gy = corrGyDps * DEG2RAD;
    const gz = corrGzDps * DEG2RAD;

    let qDot1 = 0.5 * (-q2 * gx - q3 * gy - q4 * gz);
    let qDot2 = 0.5 * (q1 * gx + q3 * gz - q4 * gy);
    let qDot3 = 0.5 * (q1 * gy - q2 * gz + q4 * gx);
    let qDot4 = 0.5 * (q1 * gz + q2 * gy - q3 * gx);

    // Continuous normalized gravity feedback (down-weighted smoothly during high-G impacts, never permanently locked out)
    if (aNorm > 0.25) {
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

        const gate = Math.exp(-Math.pow((aNorm - 1.0) / 0.38, 2));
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

  if (sample.busFault) {
    // Keep quaternion locked to calm neutral stance during active I2C bus fault so 3D shoe never spins
    const bodyEuler = gravityToOffsetEuler(sample.axG, sample.ayG, sample.azG);
    return {
      ...sample,
      gxDps: 0,
      gyDps: 0,
      gzDps: 0,
      pitchDeg: bodyEuler.pitchDeg - offsetPitch,
      rollDeg: bodyEuler.rollDeg - offsetRoll,
      yawDeg: 0,
      linAxG: 0,
      linAyG: 0,
      linAzG: 0,
      accMagG: 1.0,
      gyroMagDps: 0,
      isStationary: true,
    };
  }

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

  // Body-frame gravity vector from AHRS quaternion (100% invariant to Earth Yaw drift!)
  const [qw, qx, qy, qz] = qRaw;
  const gravX = 2 * (qx * qz - qw * qy);
  const gravY = 2 * (qw * qx + qy * qz);
  const gravZ = qw * qw - qx * qx - qy * qy + qz * qz;

  const rawMag = Math.hypot(sample.axG, sample.ayG, sample.azG);
  // IMPORTANT: Only blend raw accelerometer near 1.0g static gravity (|aNorm - 1| < 0.16g)!
  // During high-G lateral braking (2g..10g), horizontal deceleration ayG would otherwise masquerade as fake 30-45 deg ankle roll!
  const contactBlend =
    !isStationary && Math.abs(rawMag - 1.0) < 0.16
      ? 0.18 * (1 - Math.abs(rawMag - 1.0) / 0.16)
      : 0.0;
  const invMag = rawMag > 1e-6 ? 1 / rawMag : 0;
  const effGx = (1 - contactBlend) * gravX + contactBlend * (sample.axG * invMag);
  const effGy = (1 - contactBlend) * gravY + contactBlend * (sample.ayG * invMag);
  const effGz = (1 - contactBlend) * gravZ + contactBlend * (sample.azG * invMag);

  const bodyEuler = gravityToOffsetEuler(effGx, effGy, effGz);
  // Smooth in sensor body frame BEFORE subtracting calibration offsets so 2s calibration snaps to 0 deg instantly!
  const smoothedBody = ahrs.smoothStationaryAngles(
    bodyEuler.pitchDeg,
    bodyEuler.rollDeg
  );
  const pitchDeg = smoothedBody.pitchDeg - offsetPitch;
  const rollDeg = smoothedBody.rollDeg - offsetRoll;

  const linAxG = isStationary ? 0 : sample.axG - gravX;
  const linAyG = isStationary ? 0 : sample.ayG - gravY;
  const linAzG = isStationary ? 0 : sample.azG - gravZ;

  const accMagG = ahrs.stabilizeAccMag(rawMag);
  const gyroMagDps = isStationary ? 0 : Math.hypot(corrGx, corrGy, corrGz);
  const ahrsEuler = quatToEulerDeg(qRaw);
  const yawDeg = wrapAngleDeg180(ahrsEuler.yawDeg - ahrs.getYawZeroOffsetDeg());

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

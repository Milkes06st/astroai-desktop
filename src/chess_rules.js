// Astro Gambit 1 — Client-side Chess + Exact AGNNUE02 (int16 SCReLU, 8 Output Buckets) + Alpha-Beta Search
// Loads real 393 KB models/astro_gambit_nnue_v6.bin directly in the browser!
(function (global) {
  'use strict';

  const WHITE = 0, BLACK = 1;
  const PAWN = 0, KNIGHT = 1, BISHOP = 2, ROOK = 3, QUEEN = 4, KING = 5, EMPTY = 12;
  const WK_C = 1, WQ_C = 2, BK_C = 4, BQ_C = 8;
  const MATE = 30000, INF = 40000;
  const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  const FILES = 'abcdefgh';
  const PCHAR = 'PNBRQKpnbrqk';

  const MG_VAL = [82, 337, 365, 477, 1025, 0];
  const EG_VAL = [94, 281, 297, 512, 936, 0];
  const PH_INC = [0, 1, 1, 2, 4, 0];
  const MVV = [100, 320, 330, 500, 900, 20000, 0];

  const MG_PST = [
    [0,0,0,0,0,0,0,0, 98,134,61,95,68,126,34,-11, -6,7,26,31,65,56,25,-20, -14,13,6,21,23,12,17,-23, -27,-2,-5,12,17,6,10,-25, -26,-4,-4,-10,3,3,33,-12, -35,-1,-20,-23,-15,24,38,-22, 0,0,0,0,0,0,0,0],
    [-167,-89,-34,-49,61,-97,-15,-107, -73,-41,72,36,23,62,7,-17, -47,60,37,65,84,129,73,44, -9,17,19,53,37,69,18,22, -13,4,16,13,28,19,21,-8, -23,-9,12,10,19,17,25,-16, -29,-53,-12,-3,-1,18,-14,-19, -105,-21,-58,-33,-17,-28,-19,-23],
    [-29,4,-82,-37,-25,-42,7,-8, -26,16,-18,-13,30,59,18,-47, -16,37,43,40,35,50,37,-2, -4,5,19,50,37,37,7,-2, -6,13,13,26,34,12,10,4, 0,15,15,15,14,27,18,10, 4,15,16,0,7,21,33,1, -33,-3,-14,-21,-13,-12,-39,-21],
    [32,42,32,51,63,9,31,43, 27,32,58,62,80,67,26,44, -5,19,26,36,17,45,61,16, -24,-11,7,26,24,35,-8,-20, -36,-26,-12,-1,9,-7,6,-23, -45,-25,-16,-17,3,0,-5,-33, -44,-16,-20,-9,-1,11,-6,-71, -19,-13,1,17,16,7,-37,-26],
    [-28,0,29,12,59,44,43,45, -24,-39,-5,1,-16,57,28,54, -13,-17,7,8,29,56,47,57, -27,-27,-16,-16,-1,17,-2,1, -9,-26,-9,-10,-2,-4,3,-3, -14,2,-11,-2,-5,2,14,5, -35,-8,11,2,8,15,-3,1, -1,-18,-9,10,-15,-25,-31,-50],
    [-65,23,16,-15,-56,-34,2,13, 29,-1,-20,-7,-8,-4,-38,-29, -9,24,2,-16,-20,6,22,-22, -17,-20,-12,-27,-30,-25,-14,-36, -49,-1,-27,-39,-46,-44,-33,-51, -14,-14,-22,-46,-44,-30,-15,-27, 1,7,-8,-64,-43,-16,9,8, -15,36,12,-54,8,-28,24,14],
  ];
  const EG_PST = [
    [0,0,0,0,0,0,0,0, 178,173,158,134,147,132,165,187, 94,100,85,67,56,53,82,84, 32,24,13,5,-2,4,17,17, 13,9,-3,-7,-7,-8,3,-1, 4,7,-6,1,0,-5,-1,-8, 13,8,8,10,13,0,2,-7, 0,0,0,0,0,0,0,0],
    [-58,-38,-13,-28,-31,-27,-63,-99, -25,-8,-25,-2,-9,-25,-24,-52, -24,-20,10,9,-1,-9,-19,-41, -17,3,22,22,22,11,8,-18, -18,-6,16,25,16,17,4,-18, -23,-3,-1,15,10,-3,-20,-22, -42,-20,-10,-5,-2,-20,-23,-44, -29,-51,-23,-15,-22,-18,-50,-64],
    [-14,-21,-11,-8,-7,-9,-17,-24, -8,-4,7,-12,-3,-13,-4,-14, 2,-8,0,-1,-2,6,0,4, -3,9,12,9,14,10,3,2, -6,3,13,19,7,10,-3,-9, -12,-3,8,10,13,3,-7,-15, -14,-18,-7,-1,4,-9,-15,-27, -23,-9,-23,-5,-9,-16,-5,-17],
    [13,10,18,15,12,12,8,5, 11,13,13,11,-3,3,8,3, 7,7,7,5,4,-3,-5,-3, 4,3,13,1,2,1,-1,2, 3,5,8,4,-5,-6,-8,-11, -4,0,-5,-1,-7,-12,-8,-16, -6,-6,0,2,-9,-9,-11,-3, -9,2,3,-1,-5,-13,4,-20],
    [-9,22,22,27,27,19,10,20, -17,20,32,41,58,25,30,0, -20,6,9,49,47,35,19,9, 3,22,24,45,57,40,57,36, -18,28,19,47,31,34,39,23, -16,-27,15,6,9,17,10,5, -22,-23,-30,-16,-16,-23,-36,-32, -33,-28,-22,-43,-5,-32,-20,-41],
    [-74,-35,-18,-18,-11,15,4,-17, -12,17,14,17,17,38,23,11, 10,17,23,15,20,45,44,13, -8,22,24,27,26,33,26,3, -18,-4,21,24,27,23,9,-11, -19,-3,11,21,23,16,7,-9, -27,-11,4,13,14,4,-5,-17, -53,-34,-21,-11,-28,-14,-24,-43],
  ];

  const MG_TBL = Array.from({length: 12}, () => new Int32Array(64));
  const EG_TBL = Array.from({length: 12}, () => new Int32Array(64));
  for (let pt = 0; pt < 6; pt++) {
    for (let sq = 0; sq < 64; sq++) {
      MG_TBL[pt][sq] = MG_VAL[pt] + MG_PST[pt][sq ^ 56];
      EG_TBL[pt][sq] = EG_VAL[pt] + EG_PST[pt][sq ^ 56];
      MG_TBL[pt + 6][sq] = -(MG_VAL[pt] + MG_PST[pt][sq]);
      EG_TBL[pt + 6][sq] = -(EG_VAL[pt] + EG_PST[pt][sq]);
    }
  }

  // Zobrist keys (deterministic 32-bit pairs)
  let seed = 0x12345678;
  function rand32() {
    seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
    return seed >>> 0;
  }
  const ZP = new Uint32Array(12 * 64 * 2);
  for (let i = 0; i < ZP.length; i++) ZP[i] = rand32();
  const ZC = new Uint32Array(16 * 2);
  for (let i = 0; i < ZC.length; i++) ZC[i] = rand32();
  const ZEP = new Uint32Array(8 * 2);
  for (let i = 0; i < ZEP.length; i++) ZEP[i] = rand32();
  const ZS0 = rand32(), ZS1 = rand32();

  // ---- NNUE Loader (AGNNUE02 / AGNNUE01) ----
  const nnue = {
    loaded: false, L1: 256, QA: 255, QB: 128, scale: 400, buckets: 8,
    W1: null, b1: null, wo: null, bo: null,
  };

  async function loadNNUE(url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const buf = await res.arrayBuffer();
    const dv = new DataView(buf);
    const magic = String.fromCharCode(...new Uint8Array(buf, 0, 8));
    if (magic !== 'AGNNUE02' && magic !== 'AGNNUE01') throw new Error('Bad NNUE magic: ' + magic);
    const v2 = magic === 'AGNNUE02';
    nnue.L1 = dv.getUint32(8, true);
    nnue.QA = dv.getUint32(12, true);
    nnue.QB = dv.getUint32(16, true);
    nnue.scale = dv.getUint32(20, true);
    nnue.buckets = v2 ? dv.getUint32(24, true) : 1;
    let off = v2 ? 28 : 24;
    const w1Len = 768 * nnue.L1;
    nnue.W1 = new Int16Array(buf, off, w1Len); off += w1Len * 2;
    nnue.b1 = new Int16Array(buf, off, nnue.L1); off += nnue.L1 * 2;
    const woLen = nnue.buckets * nnue.L1 * 2;
    nnue.wo = new Int16Array(buf, off, woLen); off += woLen * 2;
    nnue.bo = new Int32Array(buf, off, nnue.buckets);
    nnue.loaded = true;
    return nnue;
  }

  // ---- Move encoding (packed int) ----
  // from:0..5, to:6..11, piece:12..15, cap:16..19, promo:20..22, flags:23..24 (1=EP,2=CASTLE)
  function encMove(fr, to, p, cap = 6, promo = 0, flags = 0) {
    return fr | (to << 6) | (p << 12) | (cap << 16) | (promo << 20) | (flags << 23);
  }
  function mFrom(m) { return m & 63; }
  function mTo(m) { return (m >>> 6) & 63; }
  function mPiece(m) { return (m >>> 12) & 15; }
  function mCap(m) { return (m >>> 16) & 15; }
  function mPromo(m) { return (m >>> 20) & 7; }
  function mFlags(m) { return (m >>> 23) & 3; }
  function mUci(m) {
    const f = mFrom(m), t = mTo(m), pr = mPromo(m);
    return FILES[f & 7] + ((f >> 3) + 1) + FILES[t & 7] + ((t >> 3) + 1) + (pr ? ' nbrq'[pr] : '');
  }
  function sqName(sq) { return FILES[sq & 7] + ((sq >> 3) + 1); }

  const CASTLE_MASK = [
    13,15,15,15,12,15,15,14, 15,15,15,15,15,15,15,15,
    15,15,15,15,15,15,15,15, 15,15,15,15,15,15,15,15,
    15,15,15,15,15,15,15,15, 15,15,15,15,15,15,15,15,
    15,15,15,15,15,15,15,15,  7,15,15,15, 3,15,15,11,
  ];
  const K_DIRS = [[-1,-1],[-1,0],[-1,1],[0,-1],[0,1],[1,-1],[1,0],[1,1]];
  const N_DIRS = [[-2,-1],[-2,1],[-1,-2],[-1,2],[1,-2],[1,2],[2,-1],[2,1]];
  const B_DIRS = [[-1,-1],[-1,1],[1,-1],[1,1]];
  const R_DIRS = [[-1,0],[1,0],[0,-1],[0,1]];

  class Board {
    constructor(fen = START_FEN) {
      this.sq = new Uint8Array(64).fill(EMPTY);
      this.side = WHITE;
      this.castle = 0;
      this.ep = -1;
      this.halfmove = 0;
      this.h0 = 0; this.h1 = 0;
      this.mg = 0; this.eg = 0; this.phase = 0;
      this.pieceCount = 0;
      this.kSq = [4, 60];
      // NNUE accumulator stack (int16 [2 * L1] per ply)
      this.acc = Array.from({length: 64}, () => new Int16Array(512));
      this.accPly = 0;
      this.undoStack = [];
      this.setFen(fen);
    }

    setFen(fen) {
      this.sq.fill(EMPTY);
      this.castle = 0; this.ep = -1; this.halfmove = 0;
      this.h0 = 0; this.h1 = 0;
      this.mg = 0; this.eg = 0; this.phase = 0; this.pieceCount = 0;
      this.undoStack = [];
      const parts = fen.trim().split(/\s+/);
      const rows = parts[0].split('/');
      for (let ri = 0; ri < 8; ri++) {
        let f = 0;
        const r = 7 - ri;
        for (const ch of rows[ri]) {
          if (ch >= '1' && ch <= '8') f += Number(ch);
          else {
            const p = PCHAR.indexOf(ch);
            if (p >= 0) this._put(p, r * 8 + f);
            f++;
          }
        }
      }
      this.side = parts[1] === 'b' ? BLACK : WHITE;
      if (this.side === BLACK) { this.h0 = (this.h0 ^ ZS0) >>> 0; this.h1 = (this.h1 ^ ZS1) >>> 0; }
      const cs = parts[2] || '-';
      if (cs.includes('K')) this.castle |= WK_C;
      if (cs.includes('Q')) this.castle |= WQ_C;
      if (cs.includes('k')) this.castle |= BK_C;
      if (cs.includes('q')) this.castle |= BQ_C;
      this.h0 = (this.h0 ^ ZC[this.castle * 2]) >>> 0; this.h1 = (this.h1 ^ ZC[this.castle * 2 + 1]) >>> 0;
      if (parts[3] && parts[3] !== '-') {
        this.ep = (parts[3].charCodeAt(1) - 49) * 8 + (parts[3].charCodeAt(0) - 97);
        const ef = this.ep & 7;
        this.h0 = (this.h0 ^ ZEP[ef * 2]) >>> 0; this.h1 = (this.h1 ^ ZEP[ef * 2 + 1]) >>> 0;
      }
      this.halfmove = Number(parts[4] || 0);
      this.refreshAcc();
    }

    fen() {
      let s = '';
      for (let r = 7; r >= 0; r--) {
        let empty = 0;
        for (let f = 0; f < 8; f++) {
          const p = this.sq[r * 8 + f];
          if (p === EMPTY) empty++;
          else { if (empty) { s += empty; empty = 0; } s += PCHAR[p]; }
        }
        if (empty) s += empty;
        if (r > 0) s += '/';
      }
      let cs = '';
      if (this.castle & WK_C) cs += 'K';
      if (this.castle & WQ_C) cs += 'Q';
      if (this.castle & BK_C) cs += 'k';
      if (this.castle & BQ_C) cs += 'q';
      return `${s} ${this.side === WHITE ? 'w' : 'b'} ${cs || '-'} ${this.ep >= 0 ? sqName(this.ep) : '-'} ${this.halfmove} 1`;
    }

    _put(p, s) {
      this.sq[s] = p;
      const zi = (p * 64 + s) * 2;
      this.h0 = (this.h0 ^ ZP[zi]) >>> 0; this.h1 = (this.h1 ^ ZP[zi + 1]) >>> 0;
      this.mg += MG_TBL[p][s]; this.eg += EG_TBL[p][s];
      this.phase += PH_INC[p % 6];
      this.pieceCount++;
      if (p === KING) this.kSq[0] = s;
      else if (p === 6 + KING) this.kSq[1] = s;
    }

    _rem(p, s) {
      this.sq[s] = EMPTY;
      const zi = (p * 64 + s) * 2;
      this.h0 = (this.h0 ^ ZP[zi]) >>> 0; this.h1 = (this.h1 ^ ZP[zi + 1]) >>> 0;
      this.mg -= MG_TBL[p][s]; this.eg -= EG_TBL[p][s];
      this.phase -= PH_INC[p % 6];
      this.pieceCount--;
    }

    refreshAcc() {
      this.accPly = 0;
      if (!nnue.loaded) return;
      const a = this.acc[0];
      const L1 = nnue.L1, W1 = nnue.W1, b1 = nnue.b1;
      for (let i = 0; i < L1; i++) { a[i] = b1[i]; a[L1 + i] = b1[i]; }
      for (let s = 0; s < 64; s++) {
        const p = this.sq[s];
        if (p === EMPTY) continue;
        const wf = (p * 64 + s) * L1;
        const bf = (((p + 6) % 12) * 64 + (s ^ 56)) * L1;
        for (let i = 0; i < L1; i++) {
          a[i] += W1[wf + i];
          a[L1 + i] += W1[bf + i];
        }
      }
    }

    _accAddSub(a, pAdd, sAdd, pSub, sSub) {
      const L1 = nnue.L1, W1 = nnue.W1;
      if (pSub >= 0) {
        const wf = (pSub * 64 + sSub) * L1;
        const bf = (((pSub + 6) % 12) * 64 + (sSub ^ 56)) * L1;
        for (let i = 0; i < L1; i++) { a[i] -= W1[wf + i]; a[L1 + i] -= W1[bf + i]; }
      }
      if (pAdd >= 0) {
        const wf = (pAdd * 64 + sAdd) * L1;
        const bf = (((pAdd + 6) % 12) * 64 + (sAdd ^ 56)) * L1;
        for (let i = 0; i < L1; i++) { a[i] += W1[wf + i]; a[L1 + i] += W1[bf + i]; }
      }
    }

    isAttacked(s, by) {
      const r = s >> 3, f = s & 7;
      const off = by * 6;
      // Pawns
      const pr = by === WHITE ? r - 1 : r + 1;
      if (pr >= 0 && pr < 8) {
        if (f > 0 && this.sq[pr * 8 + f - 1] === off + PAWN) return true;
        if (f < 7 && this.sq[pr * 8 + f + 1] === off + PAWN) return true;
      }
      // Knights
      for (const [dr, df] of N_DIRS) {
        const nr = r + dr, nf = f + df;
        if (nr >= 0 && nr < 8 && nf >= 0 && nf < 8 && this.sq[nr * 8 + nf] === off + KNIGHT) return true;
      }
      // King
      for (const [dr, df] of K_DIRS) {
        const nr = r + dr, nf = f + df;
        if (nr >= 0 && nr < 8 && nf >= 0 && nf < 8 && this.sq[nr * 8 + nf] === off + KING) return true;
      }
      // Diagonals
      for (const [dr, df] of B_DIRS) {
        let nr = r + dr, nf = f + df;
        while (nr >= 0 && nr < 8 && nf >= 0 && nf < 8) {
          const p = this.sq[nr * 8 + nf];
          if (p !== EMPTY) { if (p === off + BISHOP || p === off + QUEEN) return true; break; }
          nr += dr; nf += df;
        }
      }
      // Orthogonals
      for (const [dr, df] of R_DIRS) {
        let nr = r + dr, nf = f + df;
        while (nr >= 0 && nr < 8 && nf >= 0 && nf < 8) {
          const p = this.sq[nr * 8 + nf];
          if (p !== EMPTY) { if (p === off + ROOK || p === off + QUEEN) return true; break; }
          nr += dr; nf += df;
        }
      }
      return false;
    }

    inCheck(c = this.side) { return this.isAttacked(this.kSq[c], c ^ 1); }

    genPseudo(capsOnly = false) {
      const moves = [];
      const us = this.side, them = us ^ 1, off = us * 6;
      const fwd = us === WHITE ? 1 : -1;
      const startR = us === WHITE ? 1 : 6;
      const promoR = us === WHITE ? 6 : 1;
      for (let s = 0; s < 64; s++) {
        const p = this.sq[s];
        if (p === EMPTY || (p >= 6 ? 1 : 0) !== us) continue;
        const pt = p % 6, r = s >> 3, f = s & 7;
        if (pt === PAWN) {
          const nr = r + fwd;
          if (nr >= 0 && nr < 8) {
            // Push
            if (this.sq[nr * 8 + f] === EMPTY) {
              if (r === promoR) {
                moves.push(encMove(s, nr * 8 + f, p, 6, QUEEN, 0));
                if (!capsOnly) {
                  moves.push(encMove(s, nr * 8 + f, p, 6, ROOK, 0));
                  moves.push(encMove(s, nr * 8 + f, p, 6, BISHOP, 0));
                  moves.push(encMove(s, nr * 8 + f, p, 6, KNIGHT, 0));
                }
              } else if (!capsOnly) {
                moves.push(encMove(s, nr * 8 + f, p));
                if (r === startR && this.sq[(r + 2 * fwd) * 8 + f] === EMPTY)
                  moves.push(encMove(s, (r + 2 * fwd) * 8 + f, p));
              }
            }
            // Captures
            for (const df of [-1, 1]) {
              const nf = f + df;
              if (nf < 0 || nf > 7) continue;
              const to = nr * 8 + nf, tp = this.sq[to];
              if (tp !== EMPTY && (tp >= 6 ? 1 : 0) === them) {
                if (r === promoR) {
                  moves.push(encMove(s, to, p, tp % 6, QUEEN, 0));
                  moves.push(encMove(s, to, p, tp % 6, ROOK, 0));
                  moves.push(encMove(s, to, p, tp % 6, BISHOP, 0));
                  moves.push(encMove(s, to, p, tp % 6, KNIGHT, 0));
                } else moves.push(encMove(s, to, p, tp % 6));
              } else if (to === this.ep) {
                moves.push(encMove(s, to, p, 6, 0, 1));
              }
            }
          }
        } else if (pt === KNIGHT) {
          for (const [dr, df] of N_DIRS) {
            const nr = r + dr, nf = f + df;
            if (nr < 0 || nr > 7 || nf < 0 || nf > 7) continue;
            const to = nr * 8 + nf, tp = this.sq[to];
            if (tp === EMPTY) { if (!capsOnly) moves.push(encMove(s, to, p)); }
            else if ((tp >= 6 ? 1 : 0) === them) moves.push(encMove(s, to, p, tp % 6));
          }
        } else if (pt === KING) {
          for (const [dr, df] of K_DIRS) {
            const nr = r + dr, nf = f + df;
            if (nr < 0 || nr > 7 || nf < 0 || nf > 7) continue;
            const to = nr * 8 + nf, tp = this.sq[to];
            if (tp === EMPTY) { if (!capsOnly) moves.push(encMove(s, to, p)); }
            else if ((tp >= 6 ? 1 : 0) === them) moves.push(encMove(s, to, p, tp % 6));
          }
          if (!capsOnly) {
            if (us === WHITE) {
              if ((this.castle & WK_C) && this.sq[5] === EMPTY && this.sq[6] === EMPTY &&
                  !this.isAttacked(4, BLACK) && !this.isAttacked(5, BLACK) && !this.isAttacked(6, BLACK))
                moves.push(encMove(4, 6, KING, 6, 0, 2));
              if ((this.castle & WQ_C) && this.sq[3] === EMPTY && this.sq[2] === EMPTY && this.sq[1] === EMPTY &&
                  !this.isAttacked(4, BLACK) && !this.isAttacked(3, BLACK) && !this.isAttacked(2, BLACK))
                moves.push(encMove(4, 2, KING, 6, 0, 2));
            } else {
              if ((this.castle & BK_C) && this.sq[61] === EMPTY && this.sq[62] === EMPTY &&
                  !this.isAttacked(60, WHITE) && !this.isAttacked(61, WHITE) && !this.isAttacked(62, WHITE))
                moves.push(encMove(60, 62, 6 + KING, 6, 0, 2));
              if ((this.castle & BQ_C) && this.sq[59] === EMPTY && this.sq[58] === EMPTY && this.sq[57] === EMPTY &&
                  !this.isAttacked(60, WHITE) && !this.isAttacked(59, WHITE) && !this.isAttacked(58, WHITE))
                moves.push(encMove(60, 58, 6 + KING, 6, 0, 2));
            }
          }
        } else {
          const dirs = pt === BISHOP ? B_DIRS : (pt === ROOK ? R_DIRS : B_DIRS.concat(R_DIRS));
          for (const [dr, df] of dirs) {
            let nr = r + dr, nf = f + df;
            while (nr >= 0 && nr < 8 && nf >= 0 && nf < 8) {
              const to = nr * 8 + nf, tp = this.sq[to];
              if (tp === EMPTY) { if (!capsOnly) moves.push(encMove(s, to, p)); }
              else { if ((tp >= 6 ? 1 : 0) === them) moves.push(encMove(s, to, p, tp % 6)); break; }
              nr += dr; nf += df;
            }
          }
        }
      }
      return moves;
    }

    makeMove(m) {
      const us = this.side, them = us ^ 1;
      const fr = mFrom(m), to = mTo(m), p = mPiece(m), cap = mCap(m), pr = mPromo(m), fl = mFlags(m);
      this.undoStack.push({m, castle: this.castle, ep: this.ep, hm: this.halfmove, h0: this.h0, h1: this.h1});
      if (this.ep >= 0) { const ef = this.ep & 7; this.h0 = (this.h0 ^ ZEP[ef * 2]) >>> 0; this.h1 = (this.h1 ^ ZEP[ef * 2 + 1]) >>> 0; this.ep = -1; }
      this.h0 = (this.h0 ^ ZC[this.castle * 2]) >>> 0; this.h1 = (this.h1 ^ ZC[this.castle * 2 + 1]) >>> 0;
      this.halfmove = (p % 6 === PAWN || cap !== 6 || fl === 1) ? 0 : this.halfmove + 1;

      if (nnue.loaded && this.accPly < 62) {
        const nxt = this.acc[this.accPly + 1];
        nxt.set(this.acc[this.accPly]);
        if (fl === 1) this._accAddSub(nxt, -1, -1, them * 6 + PAWN, us === WHITE ? to - 8 : to + 8);
        else if (cap !== 6) this._accAddSub(nxt, -1, -1, them * 6 + cap, to);
        this._accAddSub(nxt, pr ? us * 6 + pr : p, to, p, fr);
        if (fl === 2) {
          if (to === 6) this._accAddSub(nxt, ROOK, 5, ROOK, 7);
          else if (to === 2) this._accAddSub(nxt, ROOK, 3, ROOK, 0);
          else if (to === 62) this._accAddSub(nxt, 6 + ROOK, 61, 6 + ROOK, 63);
          else if (to === 58) this._accAddSub(nxt, 6 + ROOK, 59, 6 + ROOK, 56);
        }
        this.accPly++;
      }

      if (fl === 1) this._rem(them * 6 + PAWN, us === WHITE ? to - 8 : to + 8);
      else if (cap !== 6) this._rem(them * 6 + cap, to);
      this._rem(p, fr);
      this._put(pr ? us * 6 + pr : p, to);
      if (fl === 2) {
        if (to === 6) { this._rem(ROOK, 7); this._put(ROOK, 5); }
        else if (to === 2) { this._rem(ROOK, 0); this._put(ROOK, 3); }
        else if (to === 62) { this._rem(6 + ROOK, 63); this._put(6 + ROOK, 61); }
        else if (to === 58) { this._rem(6 + ROOK, 56); this._put(6 + ROOK, 59); }
      }
      if (p % 6 === PAWN && Math.abs(to - fr) === 16) {
        this.ep = (fr + to) >> 1;
        const ef = this.ep & 7;
        this.h0 = (this.h0 ^ ZEP[ef * 2]) >>> 0; this.h1 = (this.h1 ^ ZEP[ef * 2 + 1]) >>> 0;
      }
      this.castle &= CASTLE_MASK[fr] & CASTLE_MASK[to];
      this.h0 = (this.h0 ^ ZC[this.castle * 2]) >>> 0; this.h1 = (this.h1 ^ ZC[this.castle * 2 + 1]) >>> 0;
      this.side = them; this.h0 = (this.h0 ^ ZS0) >>> 0; this.h1 = (this.h1 ^ ZS1) >>> 0;

      if (this.inCheck(us)) { this.unmakeMove(); return false; }
      return true;
    }

    unmakeMove() {
      const u = this.undoStack.pop();
      const m = u.m, fr = mFrom(m), to = mTo(m), p = mPiece(m), cap = mCap(m), pr = mPromo(m), fl = mFlags(m);
      const them = this.side, us = them ^ 1;
      this.side = us;
      if (nnue.loaded && this.accPly > 0) this.accPly--;
      if (fl === 2) {
        if (to === 6) { this._rem(ROOK, 5); this._put(ROOK, 7); }
        else if (to === 2) { this._rem(ROOK, 3); this._put(ROOK, 0); }
        else if (to === 62) { this._rem(6 + ROOK, 61); this._put(6 + ROOK, 63); }
        else if (to === 58) { this._rem(6 + ROOK, 59); this._put(6 + ROOK, 56); }
      }
      this._rem(pr ? us * 6 + pr : p, to);
      this._put(p, fr);
      if (fl === 1) this._put(them * 6 + PAWN, us === WHITE ? to - 8 : to + 8);
      else if (cap !== 6) this._put(them * 6 + cap, to);
      this.castle = u.castle; this.ep = u.ep; this.halfmove = u.hm;
      this.h0 = u.h0; this.h1 = u.h1;
    }

    legalMoves() {
      const out = [];
      for (const m of this.genPseudo(false)) {
        if (this.makeMove(m)) { out.push(m); this.unmakeMove(); }
      }
      return out;
    }

    pestoWhiteCp() {
      const mp = this.phase > 24 ? 24 : this.phase;
      return ((this.mg * mp + this.eg * (24 - mp)) / 24) | 0;
    }

    nnueStmCp() {
      const L1 = nnue.L1, qa = nnue.QA, qb = nnue.QB;
      const a = this.acc[this.accPly];
      const stmOff = this.side === WHITE ? 0 : L1;
      const oppOff = this.side === WHITE ? L1 : 0;
      let bkt = 0;
      if (nnue.buckets > 1) {
        bkt = (this.pieceCount - 2) >> 2;
        if (bkt < 0) bkt = 0;
        else if (bkt >= nnue.buckets) bkt = nnue.buckets - 1;
      }
      const woOff = bkt * L1 * 2;
      const wo = nnue.wo;
      let sum = 0;
      for (let i = 0; i < L1; i++) {
        let x = a[stmOff + i];
        if (x > 0) { if (x > qa) x = qa; sum += x * x * wo[woOff + i]; }
      }
      for (let i = 0; i < L1; i++) {
        let x = a[oppOff + i];
        if (x > 0) { if (x > qa) x = qa; sum += x * x * wo[woOff + L1 + i]; }
      }
      const out = Math.trunc(sum / qa) + nnue.bo[bkt];
      const cp = Math.trunc((out * nnue.scale) / (qa * qb));
      return cp > 5000 ? 5000 : (cp < -5000 ? -5000 : cp);
    }

    evalStm(nnWeight) {
      const peW = this.pestoWhiteCp();
      const peS = this.side === WHITE ? peW : -peW;
      if (!nnue.loaded || nnWeight <= 0) return peS;
      const nnS = this.nnueStmCp();
      if (nnWeight >= 100) return nnS;
      return Math.trunc((nnWeight * nnS + (100 - nnWeight) * peS) / 100);
    }
  }

  // ---- Fast Alpha-Beta Search with TT, PVS, Quiescence, Killers ----
  const TT_SIZE = 1 << 16;
  const TT_MASK = TT_SIZE - 1;
  const ttK0 = new Uint32Array(TT_SIZE);
  const ttK1 = new Uint32Array(TT_SIZE);
  const ttScore = new Int16Array(TT_SIZE);
  const ttDepth = new Int8Array(TT_SIZE).fill(-1);
  const ttFlag = new Uint8Array(TT_SIZE);
  const ttMove = new Int32Array(TT_SIZE);
  let killers = Array.from({length: 64}, () => [0, 0]);
  let nodes = 0, aborted = false, deadline = 0, nnW = 75, rootBest = 0;

  function scoreMove(m, ttM, ply) {
    if (m === ttM && m !== 0) return 10000000;
    const fl = mFlags(m), cap = mCap(m), pr = mPromo(m);
    if (cap !== 6 || fl === 1) return 1000000 + (fl === 1 ? 100 : MVV[cap]) * 16 - MVV[mPiece(m) % 6];
    if (pr) return 900000 + MVV[pr];
    if (ply < 64) {
      if (m === killers[ply][0]) return 800000;
      if (m === killers[ply][1]) return 700000;
    }
    return 0;
  }

  function qsearch(b, alpha, beta, ply) {
    nodes++;
    if ((nodes & 1023) === 0 && performance.now() >= deadline) { aborted = true; return 0; }
    if (ply >= 56) return b.evalStm(nnW);
    const inChk = b.inCheck(b.side);
    if (!inChk) {
      const sp = b.evalStm(nnW);
      if (sp >= beta) return beta;
      if (sp > alpha) alpha = sp;
    }
    const moves = b.genPseudo(!inChk);
    const scores = moves.map(m => scoreMove(m, 0, ply));
    let legal = 0, best = inChk ? -MATE + ply : alpha;
    for (let i = 0; i < moves.length; i++) {
      let bi = i;
      for (let j = i + 1; j < moves.length; j++) if (scores[j] > scores[bi]) bi = j;
      const m = moves[bi]; moves[bi] = moves[i]; moves[i] = m;
      const sc0 = scores[bi]; scores[bi] = scores[i]; scores[i] = sc0;
      if (!b.makeMove(m)) continue;
      legal++;
      const sc = -qsearch(b, -beta, -alpha, ply + 1);
      b.unmakeMove();
      if (aborted) return 0;
      if (sc > best) best = sc;
      if (sc >= beta) return beta;
      if (sc > alpha) alpha = sc;
    }
    if (inChk && legal === 0) return -MATE + ply;
    return best;
  }

  function negamax(b, depth, alpha, beta, ply) {
    nodes++;
    if ((nodes & 1023) === 0 && performance.now() >= deadline) { aborted = true; return 0; }
    if (ply >= 56) return b.evalStm(nnW);
    const inChk = b.inCheck(b.side);
    if (inChk && depth < 12) depth++;
    if (depth <= 0) return qsearch(b, alpha, beta, ply);

    const ti = b.h0 & TT_MASK;
    let ttM = 0;
    if (ttK0[ti] === b.h0 && ttK1[ti] === b.h1) {
      ttM = ttMove[ti];
      if (ply > 0 && ttDepth[ti] >= depth) {
        const ts = ttScore[ti], fl = ttFlag[ti];
        if (fl === 1) return ts;
        if (fl === 2 && ts >= beta) return ts;
        if (fl === 3 && ts <= alpha) return ts;
      }
    }

    const moves = b.genPseudo(false);
    const scores = moves.map(m => scoreMove(m, ttM, ply));
    const origA = alpha;
    let best = -INF, bestM = 0, legal = 0;
    for (let i = 0; i < moves.length; i++) {
      let bi = i;
      for (let j = i + 1; j < moves.length; j++) if (scores[j] > scores[bi]) bi = j;
      const m = moves[bi]; moves[bi] = moves[i]; moves[i] = m;
      const sc0 = scores[bi]; scores[bi] = scores[i]; scores[i] = sc0;
      if (!b.makeMove(m)) continue;
      legal++;
      const quiet = mCap(m) === 6 && mFlags(m) !== 1 && mPromo(m) === 0;
      let sc;
      if (legal === 1) sc = -negamax(b, depth - 1, -beta, -alpha, ply + 1);
      else {
        const red = (depth >= 3 && legal >= 4 && quiet && !inChk && !b.inCheck(b.side)) ? 1 : 0;
        sc = -negamax(b, depth - 1 - red, -alpha - 1, -alpha, ply + 1);
        if (sc > alpha && red && !aborted) sc = -negamax(b, depth - 1, -alpha - 1, -alpha, ply + 1);
        if (sc > alpha && sc < beta && !aborted) sc = -negamax(b, depth - 1, -beta, -alpha, ply + 1);
      }
      b.unmakeMove();
      if (aborted) return 0;
      if (sc > best) { best = sc; bestM = m; if (ply === 0) rootBest = m; }
      if (sc > alpha) alpha = sc;
      if (alpha >= beta) {
        if (quiet && ply < 64 && killers[ply][0] !== m) {
          killers[ply][1] = killers[ply][0]; killers[ply][0] = m;
        }
        break;
      }
    }
    if (legal === 0) return inChk ? -MATE + ply : 0;
    ttK0[ti] = b.h0; ttK1[ti] = b.h1;
    ttScore[ti] = best; ttDepth[ti] = depth; ttMove[ti] = bestM;
    ttFlag[ti] = best <= origA ? 3 : (best >= beta ? 2 : 1);
    return best;
  }

  function search(fen, maxDepth, movetimeMs, nnWeight) {
    const b = new Board(fen);
    const legal = b.legalMoves();
    if (legal.length === 0) return null;
    if (legal.length === 1) return {move: legal[0], uci: mUci(legal[0]), scoreWhite: b.side === WHITE ? b.evalStm(nnWeight) : -b.evalStm(nnWeight), depth: 1, nodes: 1, nps: 0, mate: null};
    nodes = 0; aborted = false; nnW = nnWeight;
    killers = Array.from({length: 64}, () => [0, 0]);
    const t0 = performance.now();
    deadline = t0 + movetimeMs;
    let bestM = legal[0], bestS = 0, reachedD = 0;
    for (let d = 1; d <= maxDepth; d++) {
      rootBest = bestM;
      const sc = negamax(b, d, -INF, INF, 0);
      if (aborted) break;
      bestS = sc; reachedD = d;
      if (rootBest) bestM = rootBest;
      if (Math.abs(bestS) > MATE - 100) break;
    }
    const ms = Math.max(1, performance.now() - t0);
    const scoreW = b.side === WHITE ? bestS : -bestS;
    let mate = null;
    if (Math.abs(scoreW) > MATE - 100) {
      const pl = MATE - Math.abs(scoreW);
      mate = (scoreW > 0 ? 1 : -1) * Math.max(1, Math.ceil(pl / 2));
    }
    return {move: bestM, uci: mUci(bestM), scoreWhite: scoreW, mate, depth: reachedD, nodes, nps: Math.round(nodes * 1000 / ms)};
  }

  global.AstroEngine = {Board, loadNNUE, search, mUci, mFrom, mTo, mPromo, mCap, mFlags, sqName, nnue, START_FEN};
})(window);

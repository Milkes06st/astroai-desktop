// Astro Gambit 1 - High-speed C++20 bitboard chess engine with UCI & native NN eval.
// Build: g++ -O3 -march=native -std=c++20 -pthread cpp/astro_gambit.cpp -o engine/astro_gambit_cpp

#include <algorithm>
#include <array>
#include <bit>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <iostream>
#include <sstream>
#include <string>
#include <vector>

namespace ag {

using U64 = uint64_t;
using U32 = uint32_t;
using U16 = uint16_t;
using U8  = uint8_t;

constexpr int WHITE = 0, BLACK = 1;
constexpr int PAWN = 0, KNIGHT = 1, BISHOP = 2, ROOK = 3, QUEEN = 4, KING = 5, NO_PIECE = 6;
constexpr int MATE_SCORE = 30000;
constexpr int INF = 32000;
constexpr int MAX_PLY = 128;

// Castling bits
constexpr U8 WK_CASTLE = 1, WQ_CASTLE = 2, BK_CASTLE = 4, BQ_CASTLE = 8;

inline int lsb(U64 bb) { return std::countr_zero(bb); }
inline int msb(U64 bb) { return 63 - std::countl_zero(bb); }
inline int pop_lsb(U64& bb) { int s = std::countr_zero(bb); bb &= bb - 1; return s; }
inline int popcount(U64 bb) { return std::popcount(bb); }

constexpr U64 FILE_A = 0x0101010101010101ULL;
constexpr U64 FILE_H = 0x8080808080808080ULL;
constexpr U64 NOT_A  = ~FILE_A;
constexpr U64 NOT_H  = ~FILE_H;
constexpr U64 NOT_AB = ~(FILE_A | (FILE_A << 1));
constexpr U64 NOT_GH = ~(FILE_H | (FILE_H >> 1));
constexpr U64 RANK_2 = 0x000000000000FF00ULL;
constexpr U64 RANK_7 = 0x00FF000000000000ULL;
constexpr U64 CENTER_BB = (1ULL << 27) | (1ULL << 28) | (1ULL << 35) | (1ULL << 36);

U64 FILE_MASKS[8];
U64 KNIGHT_ATK[64];
U64 KING_ATK[64];
U64 PAWN_ATK[2][64];
U64 W_SHIELD_MASK[64];
U64 B_SHIELD_MASK[64];

// Zobrist keys
U64 Z_PIECE[12][64];
U64 Z_CASTLE[16];
U64 Z_EP[8];
U64 Z_SIDE;

// PeSTO tapered piece values & PST (top-view a8..h8 first -> index sq^56 for White, sq for Black)
constexpr int MG_VAL[6] = {82, 337, 365, 477, 1025, 0};
constexpr int EG_VAL[6] = {94, 281, 297, 512, 936, 0};
constexpr int PH_INC[6] = {0, 1, 1, 2, 4, 0};
constexpr int MVV_VAL[7] = {100, 320, 330, 500, 900, 20000, 0};

constexpr int MG_PST[6][64] = {
    { // PAWN
       0,   0,   0,   0,   0,   0,   0,   0,
      98, 134,  61,  95,  68, 126,  34, -11,
      -6,   7,  26,  31,  65,  56,  25, -20,
     -14,  13,   6,  21,  23,  12,  17, -23,
     -27,  -2,  -5,  12,  17,   6,  10, -25,
     -26,  -4,  -4, -10,   3,   3,  33, -12,
     -35,  -1, -20, -23, -15,  24,  38, -22,
       0,   0,   0,   0,   0,   0,   0,   0,
    },
    { // KNIGHT
    -167, -89, -34, -49,  61, -97, -15,-107,
     -73, -41,  72,  36,  23,  62,   7, -17,
     -47,  60,  37,  65,  84, 129,  73,  44,
      -9,  17,  19,  53,  37,  69,  18,  22,
     -13,   4,  16,  13,  28,  19,  21,  -8,
     -23,  -9,  12,  10,  19,  17,  25, -16,
     -29, -53, -12,  -3,  -1,  18, -14, -19,
    -105, -21, -58, -33, -17, -28, -19, -23,
    },
    { // BISHOP
     -29,   4, -82, -37, -25, -42,   7,  -8,
     -26,  16, -18, -13,  30,  59,  18, -47,
     -16,  37,  43,  40,  35,  50,  37,  -2,
      -4,   5,  19,  50,  37,  37,   7,  -2,
      -6,  13,  13,  26,  34,  12,  10,   4,
       0,  15,  15,  15,  14,  27,  18,  10,
       4,  15,  16,   0,   7,  21,  33,   1,
     -33,  -3, -14, -21, -13, -12, -39, -21,
    },
    { // ROOK
      32,  42,  32,  51,  63,   9,  31,  43,
      27,  32,  58,  62,  80,  67,  26,  44,
      -5,  19,  26,  36,  17,  45,  61,  16,
     -24, -11,   7,  26,  24,  35,  -8, -20,
     -36, -26, -12,  -1,   9,  -7,   6, -23,
     -45, -25, -16, -17,   3,   0,  -5, -33,
     -44, -16, -20,  -9,  -1,  11,  -6, -71,
     -19, -13,   1,  17,  16,   7, -37, -26,
    },
    { // QUEEN
     -28,   0,  29,  12,  59,  44,  43,  45,
     -24, -39,  -5,   1, -16,  57,  28,  54,
     -13, -17,   7,   8,  29,  56,  47,  57,
     -27, -27, -16, -16,  -1,  17,  -2,   1,
      -9, -26,  -9, -10,  -2,  -4,   3,  -3,
     -14,   2, -11,  -2,  -5,   2,  14,   5,
     -35,  -8,  11,   2,   8,  15,  -3,   1,
      -1, -18,  -9,  10, -15, -25, -31, -50,
    },
    { // KING
     -65,  23,  16, -15, -56, -34,   2,  13,
      29,  -1, -20,  -7,  -8,  -4, -38, -29,
      -9,  24,   2, -16, -20,   6,  22, -22,
     -17, -20, -12, -27, -30, -25, -14, -36,
     -49,  -1, -27, -39, -46, -44, -33, -51,
     -14, -14, -22, -46, -44, -30, -15, -27,
       1,   7,  -8, -64, -43, -16,   9,   8,
     -15,  36,  12, -54,   8, -28,  24,  14,
    },
};

constexpr int EG_PST[6][64] = {
    { // PAWN
       0,   0,   0,   0,   0,   0,   0,   0,
     178, 173, 158, 134, 147, 132, 165, 187,
      94, 100,  85,  67,  56,  53,  82,  84,
      32,  24,  13,   5,  -2,   4,  17,  17,
      13,   9,  -3,  -7,  -7,  -8,   3,  -1,
       4,   7,  -6,   1,   0,  -5,  -1,  -8,
      13,   8,   8,  10,  13,   0,   2,  -7,
       0,   0,   0,   0,   0,   0,   0,   0,
    },
    { // KNIGHT
     -58, -38, -13, -28, -31, -27, -63, -99,
     -25,  -8, -25,  -2,  -9, -25, -24, -52,
     -24, -20,  10,   9,  -1,  -9, -19, -41,
     -17,   3,  22,  22,  22,  11,   8, -18,
     -18,  -6,  16,  25,  16,  17,   4, -18,
     -23,  -3,  -1,  15,  10,  -3, -20, -22,
     -42, -20, -10,  -5,  -2, -20, -23, -44,
     -29, -51, -23, -15, -22, -18, -50, -64,
    },
    { // BISHOP
     -14, -21, -11,  -8,  -7,  -9, -17, -24,
      -8,  -4,   7, -12,  -3, -13,  -4, -14,
       2,  -8,   0,  -1,  -2,   6,   0,   4,
      -3,   9,  12,   9,  14,  10,   3,   2,
      -6,   3,  13,  19,   7,  10,  -3,  -9,
     -12,  -3,   8,  10,  13,   3,  -7, -15,
     -14, -18,  -7,  -1,   4,  -9, -15, -27,
     -23,  -9, -23,  -5,  -9, -16,  -5, -17,
    },
    { // ROOK
      13,  10,  18,  15,  12,  12,   8,   5,
      11,  13,  13,  11,  -3,   3,   8,   3,
       7,   7,   7,   5,   4,  -3,  -5,  -3,
       4,   3,  13,   1,   2,   1,  -1,   2,
       3,   5,   8,   4,  -5,  -6,  -8, -11,
      -4,   0,  -5,  -1,  -7, -12,  -8, -16,
      -6,  -6,   0,   2,  -9,  -9, -11,  -3,
      -9,   2,   3,  -1,  -5, -13,   4, -20,
    },
    { // QUEEN
      -9,  22,  22,  27,  27,  19,  10,  20,
     -17,  20,  32,  41,  58,  25,  30,   0,
     -20,   6,   9,  49,  47,  35,  19,   9,
       3,  22,  24,  45,  57,  40,  57,  36,
     -18,  28,  19,  47,  31,  34,  39,  23,
     -16, -27,  15,   6,   9,  17,  10,   5,
     -22, -23, -30, -16, -16, -23, -36, -32,
     -33, -28, -22, -43,  -5, -32, -20, -41,
    },
    { // KING
     -74, -35, -18, -18, -11,  15,   4, -17,
     -12,  17,  14,  17,  17,  38,  23,  11,
      10,  17,  23,  15,  20,  45,  44,  13,
      -8,  22,  24,  27,  26,  33,  26,   3,
     -18,  -4,  21,  24,  27,  23,   9, -11,
     -19,  -3,  11,  21,  23,  16,   7,  -9,
     -27, -11,   4,  13,  14,   4,  -5, -17,
     -53, -34, -21, -11, -28, -14, -24, -43,
    },
};

int MG_TBL[12][64];
int EG_TBL[12][64];
int LMR_TABLE[64][64];

static inline U64 splitmix64(U64& x) {
    U64 z = (x += 0x9E3779B97F4A7C15ULL);
    z = (z ^ (z >> 30)) * 0xBF58476D1CE4E5B9ULL;
    z = (z ^ (z >> 27)) * 0x94D049BB133111EBULL;
    return z ^ (z >> 31);
}

void init_tables() {
    for (int f = 0; f < 8; ++f) FILE_MASKS[f] = FILE_A << f;
    for (int sq = 0; sq < 64; ++sq) {
        U64 b = 1ULL << sq;
        U64 n = 0;
        n |= (b & NOT_A)  << 15; n |= (b & NOT_H)  << 17;
        n |= (b & NOT_AB) << 6;  n |= (b & NOT_GH) << 10;
        n |= (b & NOT_H)  >> 15; n |= (b & NOT_A)  >> 17;
        n |= (b & NOT_GH) >> 6;  n |= (b & NOT_AB) >> 10;
        KNIGHT_ATK[sq] = n;

        U64 k = 0;
        k |= (b << 8) | (b >> 8);
        U64 lr = ((b & NOT_H) << 1) | ((b & NOT_A) >> 1);
        k |= lr | (lr << 8) | (lr >> 8);
        KING_ATK[sq] = k;

        PAWN_ATK[WHITE][sq] = ((b & NOT_A) << 7) | ((b & NOT_H) << 9);
        PAWN_ATK[BLACK][sq] = ((b & NOT_H) >> 7) | ((b & NOT_A) >> 9);

        int kf = sq & 7, kr = sq >> 3;
        U64 wm = 0, bm = 0;
        for (int f = kf - 1; f <= kf + 1; ++f) {
            if (f < 0 || f >= 8) continue;
            for (int d = 1; d <= 2; ++d) {
                int rw = kr + d;
                if (rw >= 0 && rw < 8) wm |= 1ULL << (rw * 8 + f);
                int rb = kr - d;
                if (rb >= 0 && rb < 8) bm |= 1ULL << (rb * 8 + f);
            }
        }
        W_SHIELD_MASK[sq] = wm;
        B_SHIELD_MASK[sq] = bm;
    }

    U64 seed = 0x415354524F47414DULL;
    for (int p = 0; p < 12; ++p)
        for (int sq = 0; sq < 64; ++sq)
            Z_PIECE[p][sq] = splitmix64(seed);
    for (int c = 0; c < 16; ++c) Z_CASTLE[c] = splitmix64(seed);
    for (int f = 0; f < 8; ++f) Z_EP[f] = splitmix64(seed);
    Z_SIDE = splitmix64(seed);

    for (int pt = 0; pt < 6; ++pt) {
        for (int sq = 0; sq < 64; ++sq) {
            MG_TBL[pt][sq] = MG_VAL[pt] + MG_PST[pt][sq ^ 56];
            EG_TBL[pt][sq] = EG_VAL[pt] + EG_PST[pt][sq ^ 56];
            MG_TBL[pt + 6][sq] = -(MG_VAL[pt] + MG_PST[pt][sq]);
            EG_TBL[pt + 6][sq] = -(EG_VAL[pt] + EG_PST[pt][sq]);
        }
    }

    for (int d = 1; d < 64; ++d)
        for (int m = 1; m < 64; ++m)
            LMR_TABLE[d][m] = std::max(0, int(0.65 + std::log(d) * std::log(m) / 2.25));
}

// Fast sliding attack generation (direct ray scan with compiler intrinsics)
static inline U64 bishop_attacks(int sq, U64 occ) {
    U64 atk = 0, ray, b;
    int r = sq >> 3, f = sq & 7;
    // NE
    for (int nr = r + 1, nf = f + 1; nr < 8 && nf < 8; ++nr, ++nf) {
        b = 1ULL << (nr * 8 + nf); atk |= b; if (occ & b) break;
    }
    // NW
    for (int nr = r + 1, nf = f - 1; nr < 8 && nf >= 0; ++nr, --nf) {
        b = 1ULL << (nr * 8 + nf); atk |= b; if (occ & b) break;
    }
    // SE
    for (int nr = r - 1, nf = f + 1; nr >= 0 && nf < 8; --nr, ++nf) {
        b = 1ULL << (nr * 8 + nf); atk |= b; if (occ & b) break;
    }
    // SW
    for (int nr = r - 1, nf = f - 1; nr >= 0 && nf >= 0; --nr, --nf) {
        b = 1ULL << (nr * 8 + nf); atk |= b; if (occ & b) break;
    }
    (void)ray;
    return atk;
}

static inline U64 rook_attacks(int sq, U64 occ) {
    U64 atk = 0, b;
    int r = sq >> 3, f = sq & 7;
    for (int nr = r + 1; nr < 8; ++nr) { b = 1ULL << (nr * 8 + f); atk |= b; if (occ & b) break; }
    for (int nr = r - 1; nr >= 0; --nr) { b = 1ULL << (nr * 8 + f); atk |= b; if (occ & b) break; }
    for (int nf = f + 1; nf < 8; ++nf) { b = 1ULL << (r * 8 + nf); atk |= b; if (occ & b) break; }
    for (int nf = f - 1; nf >= 0; --nf) { b = 1ULL << (r * 8 + nf); atk |= b; if (occ & b) break; }
    return atk;
}

// Move encoding: 32-bit for speed and clarity
// from: 0..5, to: 6..11, piece: 12..15, captured: 16..19, promo: 20..22 (0=none,1=N,2=B,3=R,4=Q), flags: 23..25
// flags: 1=EP, 2=CASTLE
using Move = U32;
constexpr Move FLAG_EP = 1U << 23;
constexpr Move FLAG_CASTLE = 2U << 23;

inline Move encode_move(int from, int to, int piece, int cap = NO_PIECE, int promo = 0, Move flags = 0) {
    return U32(from) | (U32(to) << 6) | (U32(piece) << 12) | (U32(cap) << 16) | (U32(promo) << 20) | flags;
}
inline int mv_from(Move m) { return m & 63; }
inline int mv_to(Move m) { return (m >> 6) & 63; }
inline int mv_piece(Move m) { return (m >> 12) & 15; }
inline int mv_cap(Move m) { return (m >> 16) & 15; }
inline int mv_promo(Move m) { return (m >> 20) & 7; }
inline bool mv_is_ep(Move m) { return (m & FLAG_EP) != 0; }
inline bool mv_is_castle(Move m) { return (m & FLAG_CASTLE) != 0; }
inline bool mv_is_capture(Move m) { return mv_cap(m) != NO_PIECE || mv_is_ep(m); }

std::string move_to_uci(Move m) {
    if (!m) return "0000";
    std::string s;
    int f = mv_from(m), t = mv_to(m);
    s += char('a' + (f & 7));
    s += char('1' + (f >> 3));
    s += char('a' + (t & 7));
    s += char('1' + (t >> 3));
    int p = mv_promo(m);
    if (p) s += " nbrq"[p];
    return s;
}

struct Undo {
    U64 hash;
    U8 castle;
    int8_t ep;
    U8 halfmove;
    int mg, eg, phase;
    Move move;
};


// =========================================================================
// Incremental int16 SCReLU NNUE: (768 -> L1) x 2 -> 1
// Exact match with train_nnue/astro_gambit_nnue_train.py (magic "AGNNUE01")
// =========================================================================
constexpr int NNUE_MAX_L1 = 512;
constexpr int NNUE_MAX_BUCKETS = 8;
constexpr int NNUE_MAX_KB = 4;

static inline int nnue_king_bucket(int persp_ksq) {
    int r = persp_ksq >> 3;
    if (r >= 2) return 3;
    int f = persp_ksq & 7;
    if (f <= 2) return 0;
    if (f <= 4) return 1;
    return 2;
}

struct NNUEWeights {
    bool loaded = false;
    U32 L1 = 256, QA = 255, QB = 64, eval_scale = 400, num_buckets = 1, king_buckets = 1;
    alignas(64) int16_t W1[NNUE_MAX_KB * 768][NNUE_MAX_L1]{};
    alignas(64) int16_t b1[NNUE_MAX_L1]{};
    alignas(64) int16_t wo[NNUE_MAX_BUCKETS][NNUE_MAX_L1 * 2]{};
    int32_t bo[NNUE_MAX_BUCKETS]{};

    bool load(const std::string& path) {
        loaded = false;
        std::ifstream f(path, std::ios::binary);
        if (!f) return false;
        char magic[8];
        f.read(magic, 8);
        if (!f) return false;
        bool v1 = (std::memcmp(magic, "AGNNUE01", 8) == 0);
        bool v2 = (std::memcmp(magic, "AGNNUE02", 8) == 0);
        bool v3 = (std::memcmp(magic, "AGNNUE03", 8) == 0);
        if (!v1 && !v2 && !v3) return false;
        f.read(reinterpret_cast<char*>(&L1), 4);
        f.read(reinterpret_cast<char*>(&QA), 4);
        f.read(reinterpret_cast<char*>(&QB), 4);
        f.read(reinterpret_cast<char*>(&eval_scale), 4);
        if (v2 || v3) f.read(reinterpret_cast<char*>(&num_buckets), 4);
        else num_buckets = 1;
        if (v3) f.read(reinterpret_cast<char*>(&king_buckets), 4);
        else king_buckets = 1;
        if (!f || (L1 != 256 && L1 != 512) || num_buckets < 1 || num_buckets > NNUE_MAX_BUCKETS ||
            king_buckets < 1 || king_buckets > NNUE_MAX_KB) return false;
        const size_t total_rows = size_t(king_buckets) * 768;
        for (size_t r = 0; r < total_rows; ++r)
            f.read(reinterpret_cast<char*>(W1[r]), sizeof(int16_t) * L1);
        f.read(reinterpret_cast<char*>(b1), sizeof(int16_t) * L1);
        for (U32 b = 0; b < num_buckets; ++b)
            f.read(reinterpret_cast<char*>(wo[b]), sizeof(int16_t) * L1 * 2);
        f.read(reinterpret_cast<char*>(bo), sizeof(int32_t) * num_buckets);
        loaded = bool(f);
        return loaded;
    }
};

NNUEWeights G_NNUE;

struct alignas(64) Accumulator {
    int16_t v[2][NNUE_MAX_L1]; // [0] = White perspective, [1] = Black perspective
    int kb[2]{0, 0};           // king bucket offset (0..king_buckets-1) per perspective

    inline void reset_side(int c) {
        std::memcpy(v[c], G_NNUE.b1, sizeof(int16_t) * G_NNUE.L1);
    }
    inline void reset() {
        reset_side(0);
        reset_side(1);
    }
    inline void add_piece(int p, int sq) {
        const int wf = kb[0] * 768 + p * 64 + sq;
        const int bf = kb[1] * 768 + ((p + 6) % 12) * 64 + (sq ^ 56);
        const int16_t* __restrict wr = G_NNUE.W1[wf];
        const int16_t* __restrict br = G_NNUE.W1[bf];
        int16_t* __restrict vw = v[0];
        int16_t* __restrict vb = v[1];
        if (__builtin_expect(G_NNUE.L1 == 256, 1)) {
            for (int i = 0; i < 256; ++i) vw[i] += wr[i];
            for (int i = 0; i < 256; ++i) vb[i] += br[i];
        } else {
            const int l1 = int(G_NNUE.L1);
            for (int i = 0; i < l1; ++i) vw[i] += wr[i];
            for (int i = 0; i < l1; ++i) vb[i] += br[i];
        }
    }
    inline void sub_piece(int p, int sq) {
        const int wf = kb[0] * 768 + p * 64 + sq;
        const int bf = kb[1] * 768 + ((p + 6) % 12) * 64 + (sq ^ 56);
        const int16_t* __restrict wr = G_NNUE.W1[wf];
        const int16_t* __restrict br = G_NNUE.W1[bf];
        int16_t* __restrict vw = v[0];
        int16_t* __restrict vb = v[1];
        if (__builtin_expect(G_NNUE.L1 == 256, 1)) {
            for (int i = 0; i < 256; ++i) vw[i] -= wr[i];
            for (int i = 0; i < 256; ++i) vb[i] -= br[i];
        } else {
            const int l1 = int(G_NNUE.L1);
            for (int i = 0; i < l1; ++i) vw[i] -= wr[i];
            for (int i = 0; i < l1; ++i) vb[i] -= br[i];
        }
    }
    inline void add_piece_side(int c, int p, int sq) {
        const int feat = (c == 0)
            ? (kb[0] * 768 + p * 64 + sq)
            : (kb[1] * 768 + ((p + 6) % 12) * 64 + (sq ^ 56));
        const int16_t* __restrict rp = G_NNUE.W1[feat];
        int16_t* __restrict vc = v[c];
        if (__builtin_expect(G_NNUE.L1 == 256, 1)) {
            for (int i = 0; i < 256; ++i) vc[i] += rp[i];
        } else {
            const int l1 = int(G_NNUE.L1);
            for (int i = 0; i < l1; ++i) vc[i] += rp[i];
        }
    }
    template<int L>
    inline int64_t screlu_dot(const int16_t* __restrict a_stm,
                              const int16_t* __restrict a_opp,
                              const int16_t* __restrict wo,
                              int32_t qa) const {
        int64_t sum = 0;
        for (int i = 0; i < L; ++i) {
            int32_t x = a_stm[i];
            x = x < 0 ? 0 : (x > qa ? qa : x);
            sum += int64_t(x * int32_t(wo[i])) * x;
        }
        for (int i = 0; i < L; ++i) {
            int32_t x = a_opp[i];
            x = x < 0 ? 0 : (x > qa ? qa : x);
            sum += int64_t(x * int32_t(wo[L + i])) * x;
        }
        return sum;
    }
    inline int evaluate_stm(int side, int piece_count) const {
        const int16_t* __restrict a_stm = v[side];
        const int16_t* __restrict a_opp = v[side ^ 1];
        U32 bkt = 0;
        if (G_NNUE.num_buckets > 1) {
            int raw_b = (piece_count - 2) >> 2;
            if (raw_b < 0) raw_b = 0;
            bkt = U32(raw_b) >= G_NNUE.num_buckets ? (G_NNUE.num_buckets - 1) : U32(raw_b);
        }
        const int16_t* __restrict wo = G_NNUE.wo[bkt];
        const int32_t qa = int32_t(G_NNUE.QA);
        const int32_t qb = int32_t(G_NNUE.QB);
        int64_t sum = __builtin_expect(G_NNUE.L1 == 256, 1)
            ? screlu_dot<256>(a_stm, a_opp, wo, qa)
            : screlu_dot<512>(a_stm, a_opp, wo, qa);
        int64_t out = (sum / qa) + G_NNUE.bo[bkt];
        int64_t cp = (out * int64_t(G_NNUE.eval_scale)) / (int64_t(qa) * qb);
        return std::clamp(int(cp), -5000, 5000);
    }
};

struct Board {
    U64 bb[12]{};      // 0..5 white P,N,B,R,Q,K; 6..11 black
    U64 occ_c[2]{};
    U64 occ = 0;
    U8 mailbox[64]{};  // 0..11 or 12 (empty)
    int side = WHITE;
    U8 castle = 0;
    int8_t ep = -1;
    U8 halfmove = 0;
    U64 hash = 0;
    int mg = 0, eg = 0, phase = 0;
    U64 history[512]{};
    int hist_len = 0;
    Accumulator acc_stack[256];
    int acc_ply = 0;

    void refresh_acc_side(int c) {
        Accumulator& a = acc_stack[acc_ply];
        a.kb[c] = (G_NNUE.king_buckets > 1 && bb[c * 6 + KING])
            ? nnue_king_bucket(c == 0 ? lsb(bb[KING]) : (lsb(bb[6 + KING]) ^ 56))
            : 0;
        a.reset_side(c);
        for (int p = 0; p < 12; ++p) {
            U64 b = bb[p];
            while (b) a.add_piece_side(c, p, pop_lsb(b));
        }
    }

    void refresh_acc() {
        acc_ply = 0;
        if (!G_NNUE.loaded) { acc_stack[0].reset(); return; }
        refresh_acc_side(0);
        refresh_acc_side(1);
    }

    void clear() {
        std::memset(bb, 0, sizeof(bb));
        occ_c[0] = occ_c[1] = occ = 0;
        std::memset(mailbox, 12, sizeof(mailbox));
        side = WHITE; castle = 0; ep = -1; halfmove = 0;
        hash = 0; mg = eg = phase = 0; hist_len = 0;
    }

    inline void put_piece(int p, int sq) {
        U64 b = 1ULL << sq;
        bb[p] |= b;
        occ_c[p >= 6] |= b;
        occ |= b;
        mailbox[sq] = U8(p);
        hash ^= Z_PIECE[p][sq];
        mg += MG_TBL[p][sq];
        eg += EG_TBL[p][sq];
        phase += PH_INC[p % 6];
    }

    inline void remove_piece(int p, int sq) {
        U64 b = 1ULL << sq;
        bb[p] ^= b;
        occ_c[p >= 6] ^= b;
        occ ^= b;
        mailbox[sq] = 12;
        hash ^= Z_PIECE[p][sq];
        mg -= MG_TBL[p][sq];
        eg -= EG_TBL[p][sq];
        phase -= PH_INC[p % 6];
    }

    inline void move_piece(int p, int from, int to) {
        U64 fb = (1ULL << from) | (1ULL << to);
        bb[p] ^= fb;
        occ_c[p >= 6] ^= fb;
        occ ^= fb;
        mailbox[from] = 12;
        mailbox[to] = U8(p);
        hash ^= Z_PIECE[p][from] ^ Z_PIECE[p][to];
        mg += MG_TBL[p][to] - MG_TBL[p][from];
        eg += EG_TBL[p][to] - EG_TBL[p][from];
    }

    void set_fen(const std::string& fen) {
        clear();
        std::istringstream ss(fen);
        std::string board_s, side_s, cast_s, ep_s;
        int hm = 0;
        ss >> board_s >> side_s >> cast_s >> ep_s >> hm;
        int r = 7, f = 0;
        for (char c : board_s) {
            if (c == '/') { --r; f = 0; }
            else if (c >= '1' && c <= '8') { f += c - '0'; }
            else {
                int p = -1;
                switch (c) {
                    case 'P': p = 0; break; case 'N': p = 1; break; case 'B': p = 2; break;
                    case 'R': p = 3; break; case 'Q': p = 4; break; case 'K': p = 5; break;
                    case 'p': p = 6; break; case 'n': p = 7; break; case 'b': p = 8; break;
                    case 'r': p = 9; break; case 'q': p = 10; break; case 'k': p = 11; break;
                }
                if (p >= 0) put_piece(p, r * 8 + f);
                ++f;
            }
        }
        side = (side_s == "b") ? BLACK : WHITE;
        if (side == BLACK) hash ^= Z_SIDE;
        for (char c : cast_s) {
            if (c == 'K') castle |= WK_CASTLE;
            if (c == 'Q') castle |= WQ_CASTLE;
            if (c == 'k') castle |= BK_CASTLE;
            if (c == 'q') castle |= BQ_CASTLE;
        }
        hash ^= Z_CASTLE[castle];
        if (ep_s != "-" && ep_s.size() == 2) {
            ep = int8_t((ep_s[1] - '1') * 8 + (ep_s[0] - 'a'));
            hash ^= Z_EP[ep & 7];
        }
        halfmove = U8(hm);
        history[hist_len++] = hash;
        refresh_acc();
    }

    inline bool is_square_attacked(int sq, int by_color) const {
        int off = by_color * 6;
        if (PAWN_ATK[by_color ^ 1][sq] & bb[off + PAWN]) return true;
        if (KNIGHT_ATK[sq] & bb[off + KNIGHT]) return true;
        if (KING_ATK[sq] & bb[off + KING]) return true;
        if (bishop_attacks(sq, occ) & (bb[off + BISHOP] | bb[off + QUEEN])) return true;
        if (rook_attacks(sq, occ) & (bb[off + ROOK] | bb[off + QUEEN])) return true;
        return false;
    }

    inline U64 attackers_to(int sq, U64 occupied) const {
        return (PAWN_ATK[BLACK][sq] & bb[PAWN])
             | (PAWN_ATK[WHITE][sq] & bb[6 + PAWN])
             | (KNIGHT_ATK[sq] & (bb[KNIGHT] | bb[6 + KNIGHT]))
             | (KING_ATK[sq] & (bb[KING] | bb[6 + KING]))
             | (bishop_attacks(sq, occupied) & (bb[BISHOP] | bb[QUEEN] | bb[6 + BISHOP] | bb[6 + QUEEN]))
             | (rook_attacks(sq, occupied) & (bb[ROOK] | bb[QUEEN] | bb[6 + ROOK] | bb[6 + QUEEN]));
    }

    // Fast Stockfish-style Static Exchange Evaluation (true iff exchange >= threshold)
    bool see_ge(Move m, int threshold = 0) const {
        static const int SEE_VAL[7] = {100, 320, 330, 500, 900, 20000, 0};
        if (mv_is_ep(m) || mv_is_castle(m)) return true;
        int from = mv_from(m), to = mv_to(m);
        int cap = mv_cap(m);
        int next_victim = mv_promo(m) ? mv_promo(m) : (mv_piece(m) % 6);
        int balance = (cap != NO_PIECE ? SEE_VAL[cap] : 0) - threshold;
        if (mv_promo(m)) balance += SEE_VAL[mv_promo(m)] - SEE_VAL[PAWN];
        if (balance < 0) return false;
        balance -= SEE_VAL[next_victim];
        if (balance >= 0) return true;

        U64 occupied = occ ^ (1ULL << from) ^ (1ULL << to);
        U64 attackers = attackers_to(to, occupied) & occupied;
        U64 diag = bb[BISHOP] | bb[QUEEN] | bb[6 + BISHOP] | bb[6 + QUEEN];
        U64 orth = bb[ROOK] | bb[QUEEN] | bb[6 + ROOK] | bb[6 + QUEEN];
        int stm = side ^ 1;

        while (true) {
            U64 my_atk = attackers & (stm == WHITE ? occ_c[0] : occ_c[1]);
            if (!my_atk) break;
            int pt = PAWN;
            U64 pick = 0;
            for (; pt <= KING; ++pt) {
                pick = my_atk & bb[stm * 6 + pt];
                if (pick) break;
            }
            if (!pick) break;
            int sq = lsb(pick);
            occupied ^= 1ULL << sq;
            if (pt == PAWN || pt == BISHOP || pt == QUEEN)
                attackers |= bishop_attacks(to, occupied) & diag;
            if (pt == ROOK || pt == QUEEN)
                attackers |= rook_attacks(to, occupied) & orth;
            attackers &= occupied;
            stm ^= 1;
            balance = -balance - 1 - SEE_VAL[pt];
            if (balance >= 0) {
                if (pt == KING && (attackers & (stm == WHITE ? occ_c[0] : occ_c[1])))
                    stm ^= 1;
                break;
            }
        }
        return stm != side;
    }

    inline bool in_check(int color) const {
        int ksq = lsb(bb[color * 6 + KING]);
        return is_square_attacked(ksq, color ^ 1);
    }

    inline bool has_non_pawn_material(int color) const {
        int off = color * 6;
        return (bb[off + KNIGHT] | bb[off + BISHOP] | bb[off + ROOK] | bb[off + QUEEN]) != 0;
    }

    inline bool is_insufficient_material() const {
        if (bb[0] | bb[6] | bb[3] | bb[9] | bb[4] | bb[10]) return false;
        int wn = popcount(bb[1]), bn = popcount(bb[7]);
        int wb = popcount(bb[2]), bb_ = popcount(bb[8]);
        return (wn + wb <= 1) && (bn + bb_ <= 1);
    }

    inline bool is_repetition() const {
        int limit = std::max(0, hist_len - 1 - int(halfmove));
        for (int i = hist_len - 3; i >= limit; i -= 2) {
            if (history[i] == hash) return true;
        }
        return false;
    }

    inline void make_null(Undo& u) {
        u.hash = hash; u.castle = castle; u.ep = ep; u.halfmove = halfmove;
        u.mg = mg; u.eg = eg; u.phase = phase; u.move = 0;
        if (ep >= 0) { hash ^= Z_EP[ep & 7]; ep = -1; }
        side ^= 1;
        hash ^= Z_SIDE;
        ++halfmove;
        history[hist_len++] = hash;
    }

    inline void unmake_null(const Undo& u) {
        --hist_len;
        side ^= 1;
        hash = u.hash; castle = u.castle; ep = u.ep; halfmove = u.halfmove;
    }

    inline bool make_move(Move m, Undo& u) {
        u.hash = hash; u.castle = castle; u.ep = ep; u.halfmove = halfmove;
        u.mg = mg; u.eg = eg; u.phase = phase; u.move = m;

        int us = side, them = side ^ 1;
        int from = mv_from(m), to = mv_to(m);
        int p = mv_piece(m), cap = mv_cap(m), promo = mv_promo(m);
        int pt = p % 6;

        if (ep >= 0) { hash ^= Z_EP[ep & 7]; ep = -1; }
        hash ^= Z_CASTLE[castle];

        ++halfmove;
        if (pt == PAWN || cap != NO_PIECE || mv_is_ep(m)) halfmove = 0;

        if (mv_is_ep(m)) {
            int cap_sq = (us == WHITE) ? (to - 8) : (to + 8);
            remove_piece(them * 6 + PAWN, cap_sq);
        } else if (cap != NO_PIECE) {
            remove_piece(them * 6 + cap, to);
        }

        if (promo) {
            remove_piece(p, from);
            put_piece(us * 6 + promo, to);
        } else {
            move_piece(p, from, to);
        }

        if (mv_is_castle(m)) {
            if (to == 6) move_piece(ROOK, 7, 5);
            else if (to == 2) move_piece(ROOK, 0, 3);
            else if (to == 62) move_piece(6 + ROOK, 63, 61);
            else if (to == 58) move_piece(6 + ROOK, 56, 59);
        }

        if (pt == PAWN && std::abs(to - from) == 16) {
            ep = int8_t((from + to) / 2);
            hash ^= Z_EP[ep & 7];
        }

        // Update castling rights
        static const U8 CASTLE_MASK[64] = {
            13,15,15,15,12,15,15,14,
            15,15,15,15,15,15,15,15,
            15,15,15,15,15,15,15,15,
            15,15,15,15,15,15,15,15,
            15,15,15,15,15,15,15,15,
            15,15,15,15,15,15,15,15,
            15,15,15,15,15,15,15,15,
             7,15,15,15, 3,15,15,11,
        };
        castle &= CASTLE_MASK[from] & CASTLE_MASK[to];
        hash ^= Z_CASTLE[castle];

        side = them;
        hash ^= Z_SIDE;

        if (in_check(us)) {
            unmake_move_raw(m, u);
            return false;
        }
        history[hist_len++] = hash;
        if (G_NNUE.loaded && acc_ply < 254) {
            int new_kb = (G_NNUE.king_buckets > 1 && pt == KING)
                ? nnue_king_bucket(us == 0 ? to : (to ^ 56))
                : acc_stack[acc_ply].kb[us];
            bool need_refresh = (new_kb != acc_stack[acc_ply].kb[us]);
            Accumulator& nxt = acc_stack[acc_ply + 1];
            nxt = acc_stack[acc_ply];
            if (need_refresh) {
                ++acc_ply;
                refresh_acc_side(us);
                // Other side only needs incremental update (its king did not move!)
                int opp = us ^ 1;
                if (mv_is_ep(m)) {
                    int cap_sq = (us == WHITE) ? (to - 8) : (to + 8);
                    const int f = (opp == 0) ? (nxt.kb[0]*768 + (them*6+PAWN)*64 + cap_sq) : (nxt.kb[1]*768 + ((them*6+PAWN+6)%12)*64 + (cap_sq^56));
                    for (int i = 0; i < NNUE_MAX_L1; ++i) nxt.v[opp][i] -= G_NNUE.W1[f][i];
                } else if (cap != NO_PIECE) {
                    int cp_p = them * 6 + cap;
                    const int f = (opp == 0) ? (nxt.kb[0]*768 + cp_p*64 + to) : (nxt.kb[1]*768 + ((cp_p+6)%12)*64 + (to^56));
                    for (int i = 0; i < NNUE_MAX_L1; ++i) nxt.v[opp][i] -= G_NNUE.W1[f][i];
                }
                const int fs = (opp == 0) ? (nxt.kb[0]*768 + p*64 + from) : (nxt.kb[1]*768 + ((p+6)%12)*64 + (from^56));
                const int fa = (opp == 0) ? (nxt.kb[0]*768 + p*64 + to)   : (nxt.kb[1]*768 + ((p+6)%12)*64 + (to^56));
                for (int i = 0; i < NNUE_MAX_L1; ++i) nxt.v[opp][i] += G_NNUE.W1[fa][i] - G_NNUE.W1[fs][i];
                if (mv_is_castle(m)) {
                    int rf = 0, rt = 0, rp = (us == WHITE) ? ROOK : (6 + ROOK);
                    if (to == 6) { rf = 7; rt = 5; } else if (to == 2) { rf = 0; rt = 3; }
                    else if (to == 62) { rf = 63; rt = 61; } else if (to == 58) { rf = 56; rt = 59; }
                    const int rfs = (opp == 0) ? (nxt.kb[0]*768 + rp*64 + rf) : (nxt.kb[1]*768 + ((rp+6)%12)*64 + (rf^56));
                    const int rfa = (opp == 0) ? (nxt.kb[0]*768 + rp*64 + rt) : (nxt.kb[1]*768 + ((rp+6)%12)*64 + (rt^56));
                    for (int i = 0; i < NNUE_MAX_L1; ++i) nxt.v[opp][i] += G_NNUE.W1[rfa][i] - G_NNUE.W1[rfs][i];
                }
            } else {
                if (mv_is_ep(m)) {
                    int cap_sq = (us == WHITE) ? (to - 8) : (to + 8);
                    nxt.sub_piece(them * 6 + PAWN, cap_sq);
                } else if (cap != NO_PIECE) {
                    nxt.sub_piece(them * 6 + cap, to);
                }
                if (promo) {
                    nxt.sub_piece(p, from);
                    nxt.add_piece(us * 6 + promo, to);
                } else {
                    nxt.sub_piece(p, from);
                    nxt.add_piece(p, to);
                }
                if (mv_is_castle(m)) {
                    if (to == 6)       { nxt.sub_piece(ROOK, 7); nxt.add_piece(ROOK, 5); }
                    else if (to == 2)  { nxt.sub_piece(ROOK, 0); nxt.add_piece(ROOK, 3); }
                    else if (to == 62) { nxt.sub_piece(6 + ROOK, 63); nxt.add_piece(6 + ROOK, 61); }
                    else if (to == 58) { nxt.sub_piece(6 + ROOK, 56); nxt.add_piece(6 + ROOK, 59); }
                }
                ++acc_ply;
            }
        }
        return true;
    }

    inline void unmake_move_raw(Move m, const Undo& u) {
        int us = side ^ 1, them = side;
        int from = mv_from(m), to = mv_to(m);
        int p = mv_piece(m), cap = mv_cap(m), promo = mv_promo(m);

        side = us;
        if (promo) {
            remove_piece(us * 6 + promo, to);
            put_piece(p, from);
        } else {
            move_piece(p, to, from);
        }
        if (mv_is_ep(m)) {
            int cap_sq = (us == WHITE) ? (to - 8) : (to + 8);
            put_piece(them * 6 + PAWN, cap_sq);
        } else if (cap != NO_PIECE) {
            put_piece(them * 6 + cap, to);
        }
        if (mv_is_castle(m)) {
            if (to == 6) move_piece(ROOK, 5, 7);
            else if (to == 2) move_piece(ROOK, 3, 0);
            else if (to == 62) move_piece(6 + ROOK, 61, 63);
            else if (to == 58) move_piece(6 + ROOK, 59, 56);
        }
        hash = u.hash; castle = u.castle; ep = u.ep; halfmove = u.halfmove;
        mg = u.mg; eg = u.eg; phase = u.phase;
    }

    inline void unmake_move(Move m, const Undo& u) {
        --hist_len;
        if (G_NNUE.loaded && acc_ply > 0) --acc_ply;
        unmake_move_raw(m, u);
    }

    int generate_moves(Move* moves, bool captures_only = false) const {
        int n = 0;
        int us = side, them = side ^ 1;
        int off = us * 6;
        U64 enemy = occ_c[them];
        U64 target_mask = captures_only ? enemy : ~occ_c[us];

        // Pawns
        U64 pawns = bb[off + PAWN];
        if (us == WHITE) {
            U64 push1 = (pawns << 8) & ~occ;
            U64 promo_push = push1 & 0xFF00000000000000ULL;
            U64 quiet_push = push1 & ~0xFF00000000000000ULL;
            while (promo_push) {
                int to = pop_lsb(promo_push), fr = to - 8;
                moves[n++] = encode_move(fr, to, off + PAWN, NO_PIECE, QUEEN);
                if (!captures_only) {
                    moves[n++] = encode_move(fr, to, off + PAWN, NO_PIECE, ROOK);
                    moves[n++] = encode_move(fr, to, off + PAWN, NO_PIECE, BISHOP);
                    moves[n++] = encode_move(fr, to, off + PAWN, NO_PIECE, KNIGHT);
                }
            }
            if (!captures_only) {
                U64 push2 = ((pawns & RANK_2) << 8) & ~occ;
                push2 = (push2 << 8) & ~occ;
                while (quiet_push) { int to = pop_lsb(quiet_push); moves[n++] = encode_move(to - 8, to, off + PAWN); }
                while (push2) { int to = pop_lsb(push2); moves[n++] = encode_move(to - 16, to, off + PAWN); }
            }
            U64 cap_l = ((pawns & NOT_A) << 7) & enemy;
            U64 cap_r = ((pawns & NOT_H) << 9) & enemy;
            while (cap_l) {
                int to = pop_lsb(cap_l), fr = to - 7, cp = mailbox[to] % 6;
                if (to >= 56) {
                    moves[n++] = encode_move(fr, to, off + PAWN, cp, QUEEN);
                    moves[n++] = encode_move(fr, to, off + PAWN, cp, ROOK);
                    moves[n++] = encode_move(fr, to, off + PAWN, cp, BISHOP);
                    moves[n++] = encode_move(fr, to, off + PAWN, cp, KNIGHT);
                } else moves[n++] = encode_move(fr, to, off + PAWN, cp);
            }
            while (cap_r) {
                int to = pop_lsb(cap_r), fr = to - 9, cp = mailbox[to] % 6;
                if (to >= 56) {
                    moves[n++] = encode_move(fr, to, off + PAWN, cp, QUEEN);
                    moves[n++] = encode_move(fr, to, off + PAWN, cp, ROOK);
                    moves[n++] = encode_move(fr, to, off + PAWN, cp, BISHOP);
                    moves[n++] = encode_move(fr, to, off + PAWN, cp, KNIGHT);
                } else moves[n++] = encode_move(fr, to, off + PAWN, cp);
            }
            if (ep >= 0) {
                U64 ep_p = PAWN_ATK[BLACK][ep] & pawns;
                while (ep_p) { int fr = pop_lsb(ep_p); moves[n++] = encode_move(fr, ep, off + PAWN, NO_PIECE, 0, FLAG_EP); }
            }
        } else {
            U64 push1 = (pawns >> 8) & ~occ;
            U64 promo_push = push1 & 0x00000000000000FFULL;
            U64 quiet_push = push1 & ~0x00000000000000FFULL;
            while (promo_push) {
                int to = pop_lsb(promo_push), fr = to + 8;
                moves[n++] = encode_move(fr, to, off + PAWN, NO_PIECE, QUEEN);
                if (!captures_only) {
                    moves[n++] = encode_move(fr, to, off + PAWN, NO_PIECE, ROOK);
                    moves[n++] = encode_move(fr, to, off + PAWN, NO_PIECE, BISHOP);
                    moves[n++] = encode_move(fr, to, off + PAWN, NO_PIECE, KNIGHT);
                }
            }
            if (!captures_only) {
                U64 push2 = ((pawns & RANK_7) >> 8) & ~occ;
                push2 = (push2 >> 8) & ~occ;
                while (quiet_push) { int to = pop_lsb(quiet_push); moves[n++] = encode_move(to + 8, to, off + PAWN); }
                while (push2) { int to = pop_lsb(push2); moves[n++] = encode_move(to + 16, to, off + PAWN); }
            }
            U64 cap_l = ((pawns & NOT_H) >> 7) & enemy;
            U64 cap_r = ((pawns & NOT_A) >> 9) & enemy;
            while (cap_l) {
                int to = pop_lsb(cap_l), fr = to + 7, cp = mailbox[to] % 6;
                if (to < 8) {
                    moves[n++] = encode_move(fr, to, off + PAWN, cp, QUEEN);
                    moves[n++] = encode_move(fr, to, off + PAWN, cp, ROOK);
                    moves[n++] = encode_move(fr, to, off + PAWN, cp, BISHOP);
                    moves[n++] = encode_move(fr, to, off + PAWN, cp, KNIGHT);
                } else moves[n++] = encode_move(fr, to, off + PAWN, cp);
            }
            while (cap_r) {
                int to = pop_lsb(cap_r), fr = to + 9, cp = mailbox[to] % 6;
                if (to < 8) {
                    moves[n++] = encode_move(fr, to, off + PAWN, cp, QUEEN);
                    moves[n++] = encode_move(fr, to, off + PAWN, cp, ROOK);
                    moves[n++] = encode_move(fr, to, off + PAWN, cp, BISHOP);
                    moves[n++] = encode_move(fr, to, off + PAWN, cp, KNIGHT);
                } else moves[n++] = encode_move(fr, to, off + PAWN, cp);
            }
            if (ep >= 0) {
                U64 ep_p = PAWN_ATK[WHITE][ep] & pawns;
                while (ep_p) { int fr = pop_lsb(ep_p); moves[n++] = encode_move(fr, ep, off + PAWN, NO_PIECE, 0, FLAG_EP); }
            }
        }

        // Knights
        U64 knights = bb[off + KNIGHT];
        while (knights) {
            int fr = pop_lsb(knights);
            U64 atk = KNIGHT_ATK[fr] & target_mask;
            while (atk) { int to = pop_lsb(atk); int cp = (mailbox[to] < 12) ? (mailbox[to] % 6) : NO_PIECE; moves[n++] = encode_move(fr, to, off + KNIGHT, cp); }
        }
        // Bishops
        U64 bishops = bb[off + BISHOP];
        while (bishops) {
            int fr = pop_lsb(bishops);
            U64 atk = bishop_attacks(fr, occ) & target_mask;
            while (atk) { int to = pop_lsb(atk); int cp = (mailbox[to] < 12) ? (mailbox[to] % 6) : NO_PIECE; moves[n++] = encode_move(fr, to, off + BISHOP, cp); }
        }
        // Rooks
        U64 rooks = bb[off + ROOK];
        while (rooks) {
            int fr = pop_lsb(rooks);
            U64 atk = rook_attacks(fr, occ) & target_mask;
            while (atk) { int to = pop_lsb(atk); int cp = (mailbox[to] < 12) ? (mailbox[to] % 6) : NO_PIECE; moves[n++] = encode_move(fr, to, off + ROOK, cp); }
        }
        // Queens
        U64 queens = bb[off + QUEEN];
        while (queens) {
            int fr = pop_lsb(queens);
            U64 atk = (bishop_attacks(fr, occ) | rook_attacks(fr, occ)) & target_mask;
            while (atk) { int to = pop_lsb(atk); int cp = (mailbox[to] < 12) ? (mailbox[to] % 6) : NO_PIECE; moves[n++] = encode_move(fr, to, off + QUEEN, cp); }
        }
        // King
        int ksq = lsb(bb[off + KING]);
        U64 kat = KING_ATK[ksq] & target_mask;
        while (kat) { int to = pop_lsb(kat); int cp = (mailbox[to] < 12) ? (mailbox[to] % 6) : NO_PIECE; moves[n++] = encode_move(ksq, to, off + KING, cp); }

        // Castling
        if (!captures_only) {
            if (us == WHITE) {
                if ((castle & WK_CASTLE) && !(occ & 0x60ULL) && !is_square_attacked(4, BLACK) && !is_square_attacked(5, BLACK) && !is_square_attacked(6, BLACK))
                    moves[n++] = encode_move(4, 6, KING, NO_PIECE, 0, FLAG_CASTLE);
                if ((castle & WQ_CASTLE) && !(occ & 0x0EULL) && !is_square_attacked(4, BLACK) && !is_square_attacked(3, BLACK) && !is_square_attacked(2, BLACK))
                    moves[n++] = encode_move(4, 2, KING, NO_PIECE, 0, FLAG_CASTLE);
            } else {
                if ((castle & BK_CASTLE) && !(occ & (0x60ULL << 56)) && !is_square_attacked(60, WHITE) && !is_square_attacked(61, WHITE) && !is_square_attacked(62, WHITE))
                    moves[n++] = encode_move(60, 62, 6 + KING, NO_PIECE, 0, FLAG_CASTLE);
                if ((castle & BQ_CASTLE) && !(occ & (0x0EULL << 56)) && !is_square_attacked(60, WHITE) && !is_square_attacked(59, WHITE) && !is_square_attacked(58, WHITE))
                    moves[n++] = encode_move(60, 58, 6 + KING, NO_PIECE, 0, FLAG_CASTLE);
            }
        }
        return n;
    }

    inline int pesto_white_cp() const {
        int mg_s = mg, eg_s = eg;
        // Bishop pair
        if (popcount(bb[2]) >= 2) { mg_s += 30; eg_s += 48; }
        if (popcount(bb[8]) >= 2) { mg_s -= 30; eg_s -= 48; }

        // Pawn structure: passed, doubled, isolated (tiny bitboard cost)
        U64 wp = bb[0], bp = bb[6];
        int w_cnt[8], b_cnt[8];
        int w_max[8], w_min[8], b_max[8], b_min[8];
        for (int f = 0; f < 8; ++f) {
            U64 wf = wp & FILE_MASKS[f];
            U64 bf = bp & FILE_MASKS[f];
            w_cnt[f] = popcount(wf);
            b_cnt[f] = popcount(bf);
            if (wf) { w_max[f] = msb(wf) >> 3; w_min[f] = lsb(wf) >> 3; }
            else    { w_max[f] = -1; w_min[f] = 8; }
            if (bf) { b_max[f] = msb(bf) >> 3; b_min[f] = lsb(bf) >> 3; }
            else    { b_max[f] = -1; b_min[f] = 8; }
        }
        static const int PASSED_MG[8] = {0, 5, 10, 18, 32, 55, 95, 0};
        static const int PASSED_EG[8] = {0, 10, 20, 38, 65, 110, 175, 0};
        for (int f = 0; f < 8; ++f) {
            int lo = f > 0 ? f - 1 : 0, hi = f < 7 ? f + 1 : 7;
            if (w_cnt[f]) {
                if (w_cnt[f] > 1) { mg_s -= 10 * (w_cnt[f] - 1); eg_s -= 16 * (w_cnt[f] - 1); }
                if ((f == 0 || !w_cnt[f - 1]) && (f == 7 || !w_cnt[f + 1])) { mg_s -= 12; eg_s -= 16; }
                int r = w_max[f];
                bool passed = true;
                for (int g = lo; g <= hi; ++g) if (b_max[g] > r) { passed = false; break; }
                if (passed) { mg_s += PASSED_MG[r]; eg_s += PASSED_EG[r]; }
            }
            if (b_cnt[f]) {
                if (b_cnt[f] > 1) { mg_s += 10 * (b_cnt[f] - 1); eg_s += 16 * (b_cnt[f] - 1); }
                if ((f == 0 || !b_cnt[f - 1]) && (f == 7 || !b_cnt[f + 1])) { mg_s += 12; eg_s += 16; }
                int r = b_min[f];
                bool passed = true;
                for (int g = lo; g <= hi; ++g) if (w_min[g] < r) { passed = false; break; }
                if (passed) { mg_s -= PASSED_MG[7 - r]; eg_s -= PASSED_EG[7 - r]; }
            }
        }
        int mg_p = phase > 24 ? 24 : phase;
        return (mg_s * mg_p + eg_s * (24 - mg_p)) / 24;
    }
};

// =========================================================================
// Native C++ Neural Evaluator (loads astro_gambit_1.bin)
// =========================================================================
struct NeuralNet {
    bool loaded = false;
    U32 in_dim = 0, h1 = 0, h2 = 0, h3 = 0;
    float tanh_scale = 400.0f;
    std::vector<float> W1, b1, W2, b2, W3, b3, W4, b4;

    bool load(const std::string& path) {
        loaded = false;
        std::ifstream f(path, std::ios::binary);
        if (!f) return false;
        char magic[8];
        f.read(magic, 8);
        if (!f || std::memcmp(magic, "AGMB1BIN", 8) != 0) return false;
        U32 ver = 0;
        f.read(reinterpret_cast<char*>(&ver), 4);
        f.read(reinterpret_cast<char*>(&in_dim), 4);
        f.read(reinterpret_cast<char*>(&h1), 4);
        f.read(reinterpret_cast<char*>(&h2), 4);
        f.read(reinterpret_cast<char*>(&h3), 4);
        f.read(reinterpret_cast<char*>(&tanh_scale), 4);
        if (!f || ver != 1 || h1 > 2048 || h2 > 1024 || h3 > 512) return false;

        W1.resize(size_t(in_dim) * h1); b1.resize(h1);
        W2.resize(size_t(h1) * h2);     b2.resize(h2);
        W3.resize(size_t(h2) * h3);     b3.resize(h3);
        W4.resize(h3);                  b4.resize(1);

        auto read_v = [&](std::vector<float>& v) {
            f.read(reinterpret_cast<char*>(v.data()), v.size() * sizeof(float));
        };
        read_v(W1); read_v(b1);
        read_v(W2); read_v(b2);
        read_v(W3); read_v(b3);
        read_v(W4); read_v(b4);
        loaded = bool(f);
        return loaded;
    }

    int eval_white_cp(const Board& b) const {
        alignas(64) float a1[2048];
        alignas(64) float a2[1024];
        alignas(64) float a3[512];

        const float* __restrict w1p = W1.data();
        const float* __restrict b1p = b1.data();
        for (U32 j = 0; j < h1; ++j) a1[j] = b1p[j];

        auto add_row = [&](int row) {
            const float* __restrict rp = w1p + size_t(row) * h1;
            for (U32 j = 0; j < h1; ++j) a1[j] += rp[j];
        };

        for (int p = 0; p < 12; ++p) {
            U64 bb = b.bb[p];
            int base = p * 64;
            while (bb) add_row(base + pop_lsb(bb));
        }
        if (b.side == WHITE) add_row(768);
        if (b.castle & WK_CASTLE) add_row(769);
        if (b.castle & WQ_CASTLE) add_row(770);
        if (b.castle & BK_CASTLE) add_row(771);
        if (b.castle & BQ_CASTLE) add_row(772);

        if (in_dim >= 789) {
            U64 wp = b.bb[0], bp = b.bb[6];
            int wp_c = popcount(wp), bp_c = popcount(bp);
            int wn_c = popcount(b.bb[1]), bn_c = popcount(b.bb[7]);
            int wb_c = popcount(b.bb[2]), bb_c = popcount(b.bb[8]);
            int wr_c = popcount(b.bb[3]), br_c = popcount(b.bb[9]);
            int wq_c = popcount(b.bb[4]), bq_c = popcount(b.bb[10]);

            int nonpawn = (wn_c + bn_c + wb_c + bb_c) * 3 + (wr_c + br_c) * 5 + (wq_c + bq_c) * 9;
            int mat_diff = (wp_c - bp_c) + (wn_c - bn_c + wb_c - bb_c) * 3 + (wr_c - br_c) * 5 + (wq_c - bq_c) * 9;

            int w_cnt[8]{}, b_cnt[8]{}, w_max[8], w_min[8], b_max[8];
            for (int f = 0; f < 8; ++f) {
                w_max[f] = -1; w_min[f] = 8; b_max[f] = -1;
                U64 wf = wp & FILE_MASKS[f];
                if (wf) { w_cnt[f] = popcount(wf); w_max[f] = msb(wf) >> 3; w_min[f] = lsb(wf) >> 3; }
                U64 bf = bp & FILE_MASKS[f];
                if (bf) { b_cnt[f] = popcount(bf); b_max[f] = msb(bf) >> 3; }
            }
            int w_passed = 0, b_passed = 0, w_doubled = 0, b_doubled = 0, w_iso = 0, b_iso = 0;
            for (int f = 0; f < 8; ++f) {
                int lo = f > 0 ? f - 1 : 0, hi = f < 7 ? f + 1 : 7;
                if (w_cnt[f]) {
                    if (w_cnt[f] > 1) w_doubled += w_cnt[f] - 1;
                    if ((f == 0 || !w_cnt[f - 1]) && (f == 7 || !w_cnt[f + 1])) ++w_iso;
                    bool ok = true;
                    for (int g = lo; g <= hi; ++g) if (b_max[g] > w_max[f]) { ok = false; break; }
                    if (ok) ++w_passed;
                }
                if (b_cnt[f]) {
                    if (b_cnt[f] > 1) b_doubled += b_cnt[f] - 1;
                    if ((f == 0 || !b_cnt[f - 1]) && (f == 7 || !b_cnt[f + 1])) ++b_iso;
                    bool ok = true;
                    for (int g = lo; g <= hi; ++g) if (w_min[g] < b_max[f]) { ok = false; break; }
                    if (ok) ++b_passed;
                }
            }
            int wk = b.bb[5] ? lsb(b.bb[5]) : -1;
            int bk = b.bb[11] ? lsb(b.bb[11]) : -1;
            int w_sh = wk >= 0 ? popcount(wp & W_SHIELD_MASK[wk]) : 0;
            int b_sh = bk >= 0 ? popcount(bp & B_SHIELD_MASK[bk]) : 0;
            int w_ct = popcount((wp | b.bb[1] | b.bb[2]) & CENTER_BB);
            int b_ct = popcount((bp | b.bb[7] | b.bb[8]) & CENTER_BB);

            float d[16] = {
                std::clamp(mat_diff / 12.0f, -1.5f, 1.5f),
                std::min(1.0f, nonpawn / 64.0f),
                wp_c / 8.0f, bp_c / 8.0f,
                wb_c >= 2 ? 1.0f : 0.0f, bb_c >= 2 ? 1.0f : 0.0f,
                std::min(1.0f, w_passed / 4.0f), std::min(1.0f, b_passed / 4.0f),
                std::min(1.0f, w_doubled / 4.0f), std::min(1.0f, b_doubled / 4.0f),
                std::min(1.0f, w_iso / 4.0f), std::min(1.0f, b_iso / 4.0f),
                w_sh / 6.0f, b_sh / 6.0f,
                std::min(1.0f, w_ct / 4.0f), std::min(1.0f, b_ct / 4.0f),
            };
            for (int i = 0; i < 16; ++i) {
                float di = d[i];
                if (di == 0.0f) continue;
                const float* rp = w1p + size_t(773 + i) * h1;
                for (U32 j = 0; j < h1; ++j) a1[j] += di * rp[j];
            }
        }

        // Layer 1 ReLU + Layer 2 (AVX-512 friendly)
        const float* __restrict b2p = b2.data();
        for (U32 j = 0; j < h2; ++j) a2[j] = b2p[j];
        const float* __restrict w2p = W2.data();
        for (U32 i = 0; i < h1; ++i) {
            float v = a1[i];
            if (v <= 0.0f) continue;
            const float* __restrict rp = w2p + size_t(i) * h2;
            for (U32 j = 0; j < h2; ++j) a2[j] += v * rp[j];
        }
        // Layer 2 ReLU + Layer 3
        const float* __restrict b3p = b3.data();
        for (U32 j = 0; j < h3; ++j) a3[j] = b3p[j];
        const float* __restrict w3p = W3.data();
        for (U32 i = 0; i < h2; ++i) {
            float v = a2[i];
            if (v <= 0.0f) continue;
            const float* __restrict rp = w3p + size_t(i) * h3;
            for (U32 j = 0; j < h3; ++j) a3[j] += v * rp[j];
        }
        // Output
        float logit = b4[0];
        for (U32 i = 0; i < h3; ++i) {
            float v = a3[i];
            if (v > 0.0f) logit += v * W4[i];
        }
        float y = std::tanh(logit);
        if (y > 0.999f) y = 0.999f;
        else if (y < -0.999f) y = -0.999f;
        float cp = tanh_scale * std::atanh(y);
        return std::clamp(int(cp), -5000, 5000);
    }
};

// =========================================================================
// Transposition Table
// =========================================================================
struct TTEntry {
    U64 key = 0;
    int16_t score = 0;
    int8_t depth = -1;
    U8 flag = 0; // 0=NONE, 1=EXACT, 2=LOWER, 3=UPPER
    Move move = 0;
};

struct EvalEntry {
    U64 key = 0;
    int32_t score = 0;
};

struct Searcher {
    static constexpr size_t EVAL_CACHE_SIZE = 1 << 16; // 65536 entries (~1 MB)
    static constexpr size_t EVAL_CACHE_MASK = EVAL_CACHE_SIZE - 1;
    std::vector<TTEntry> tt;
    U64 tt_mask = 0;
    mutable std::vector<EvalEntry> eval_cache;
    Move killers[MAX_PLY][2]{};
    Move countermove[12][64]{};
    Move move_stack[MAX_PLY]{};
    int history[2][64][64]{};
    int eval_stack[MAX_PLY]{};
    NeuralNet nn;
    int nn_weight = 100; // 0..100 percent
    U64 nodes = 0;
    U64 max_nodes = 0;
    bool aborted = false;
    std::chrono::steady_clock::time_point deadline;
    bool use_time = false;

    Searcher(int hash_mb = 32) : eval_cache(EVAL_CACHE_SIZE) { set_hash_mb(hash_mb); }

    void set_hash_mb(int mb) {
        size_t bytes = size_t(std::clamp(mb, 4, 256)) * 1024 * 1024;
        size_t cap = 1;
        while (cap * 2 * sizeof(TTEntry) <= bytes) cap <<= 1;
        tt.assign(cap, TTEntry{});
        tt_mask = cap - 1;
    }

    void clear() {
        std::fill(tt.begin(), tt.end(), TTEntry{});
        std::fill(eval_cache.begin(), eval_cache.end(), EvalEntry{});
        std::memset(killers, 0, sizeof(killers));
        std::memset(countermove, 0, sizeof(countermove));
        std::memset(move_stack, 0, sizeof(move_stack));
        std::memset(history, 0, sizeof(history));
    }

    inline int eval_stm(const Board& b) const {
        if (G_NNUE.loaded && nn_weight > 0) {
            int n_stm = b.acc_stack[b.acc_ply].evaluate_stm(b.side, popcount(b.occ));
            if (nn_weight >= 100) return n_stm;
            int pe_w = b.pesto_white_cp();
            int pe_stm = (b.side == WHITE) ? pe_w : -pe_w;
            return (nn_weight * n_stm + (100 - nn_weight) * pe_stm) / 100;
        }
        if (nn.loaded && nn_weight > 0) {
            EvalEntry& ee = eval_cache[b.hash & EVAL_CACHE_MASK];
            int w_cp;
            if (ee.key == b.hash) {
                w_cp = ee.score;
            } else {
                int pe = b.pesto_white_cp();
                int n_cp = nn.eval_white_cp(b);
                w_cp = (nn_weight * n_cp + (100 - nn_weight) * pe) / 100;
                ee.key = b.hash;
                ee.score = w_cp;
            }
            return (b.side == WHITE) ? w_cp : -w_cp;
        }
        int w_cp = b.pesto_white_cp();
        return (b.side == WHITE) ? w_cp : -w_cp;
    }

    inline void check_stop() {
        if ((nodes & 2047) != 0) return;
        if (max_nodes && nodes >= max_nodes) { aborted = true; return; }
        if (use_time && std::chrono::steady_clock::now() >= deadline) { aborted = true; }
    }

    inline int score_move(const Board& b, Move m, Move tt_move, int ply) const {
        if (m == tt_move && m != 0) return 10'000'000;
        if (mv_is_capture(m)) {
            int v = mv_is_ep(m) ? 100 : MVV_VAL[mv_cap(m)];
            int a = MVV_VAL[mv_piece(m) % 6];
            int mvv = v * 16 - a;
            if (mv_is_ep(m) || v >= a || b.see_ge(m, 0))
                return 1'000'000 + mvv;
            return -200'000 + mvv; // losing captures searched after quiets
        }
        int pr = mv_promo(m);
        if (pr) return 900'000 + MVV_VAL[pr];
        if (ply < MAX_PLY) {
            if (m == killers[ply][0]) return 800'000;
            if (m == killers[ply][1]) return 700'000;
            if (ply > 0 && move_stack[ply - 1] != 0) {
                Move pm = move_stack[ply - 1];
                if (m == countermove[mv_piece(pm)][mv_to(pm)]) return 650'000;
            }
        }
        return history[b.side][mv_from(m)][mv_to(m)];
    }

    inline int to_tt_score(int score, int ply) {
        if (score > MATE_SCORE - MAX_PLY) return score + ply;
        if (score < -MATE_SCORE + MAX_PLY) return score - ply;
        return score;
    }
    inline int from_tt_score(int score, int ply) {
        if (score > MATE_SCORE - MAX_PLY) return score - ply;
        if (score < -MATE_SCORE + MAX_PLY) return score + ply;
        return score;
    }

    int qsearch(Board& b, int alpha, int beta, int ply) {
        ++nodes;
        check_stop();
        if (aborted) return 0;
        if (ply >= MAX_PLY - 1) return eval_stm(b);
        if (b.is_insufficient_material() || b.halfmove >= 100) return 0;

        TTEntry& te = tt[b.hash & tt_mask];
        Move tt_move = 0;
        if (te.key == b.hash) {
            tt_move = te.move;
            int ts = from_tt_score(te.score, ply);
            if (te.flag == 1) return ts;
            if (te.flag == 2 && ts >= beta) return ts;
            if (te.flag == 3 && ts <= alpha) return ts;
        }

        int orig_alpha = alpha;
        bool in_chk = b.in_check(b.side);
        if (!in_chk) {
            int stand_pat = eval_stm(b);
            if (stand_pat >= beta) return beta;
            if (stand_pat > alpha) alpha = stand_pat;
        }

        Move moves[256];
        int scores[256];
        int nm = b.generate_moves(moves, !in_chk);
        for (int i = 0; i < nm; ++i) scores[i] = score_move(b, moves[i], tt_move, ply);

        int legal = 0;
        int best = in_chk ? (-MATE_SCORE + ply) : alpha;
        Move best_move = 0;
        for (int i = 0; i < nm; ++i) {
            // Selection sort next best
            int bi = i;
            for (int j = i + 1; j < nm; ++j) if (scores[j] > scores[bi]) bi = j;
            std::swap(moves[i], moves[bi]);
            std::swap(scores[i], scores[bi]);
            Move m = moves[i];

            // Delta pruning & SEE pruning (when not in check)
            if (!in_chk && !mv_promo(m)) {
                int gain = mv_is_ep(m) ? 100 : MVV_VAL[mv_cap(m)];
                if (best + gain + 200 < alpha) continue;
                if (!b.see_ge(m, 0)) continue;
            }

            Undo u;
            if (!b.make_move(m, u)) continue;
            ++legal;
            if (ply < MAX_PLY) move_stack[ply] = m;
            int sc = -qsearch(b, -beta, -alpha, ply + 1);
            b.unmake_move(m, u);
            if (aborted) return 0;
            if (sc > best) { best = sc; best_move = m; }
            if (sc >= beta) {
                if (te.key != b.hash || te.depth <= 0) {
                    te.key = b.hash;
                    te.score = int16_t(to_tt_score(beta, ply));
                    te.depth = 0;
                    te.flag = 2;
                    te.move = best_move;
                }
                return beta;
            }
            if (sc > alpha) alpha = sc;
        }
        if (in_chk && legal == 0) return -MATE_SCORE + ply;
        if (te.key != b.hash || te.depth <= 0) {
            te.key = b.hash;
            te.score = int16_t(to_tt_score(best, ply));
            te.depth = 0;
            te.flag = (best <= orig_alpha) ? 3 : 1;
            te.move = best_move;
        }
        return best;
    }

    int negamax(Board& b, int depth, int alpha, int beta, int ply, bool allow_null = true) {
        ++nodes;
        check_stop();
        if (aborted) return 0;

        bool is_pv = (beta - alpha) > 1;
        if (ply > 0 && (b.is_repetition() || b.halfmove >= 100 || b.is_insufficient_material()))
            return 0;
        if (ply >= MAX_PLY - 1) return eval_stm(b);

        bool in_chk = b.in_check(b.side);
        if (in_chk && depth < 24) ++depth;
        if (depth <= 0) return qsearch(b, alpha, beta, ply);

        TTEntry& te = tt[b.hash & tt_mask];
        Move tt_move = (te.key == b.hash) ? te.move : 0;
        int tt_score = -INF;
        if (te.key == b.hash) {
            tt_score = from_tt_score(te.score, ply);
            if (!is_pv && ply > 0 && te.depth >= depth) {
                if (te.flag == 1) return tt_score;
                if (te.flag == 2 && tt_score >= beta) return tt_score;
                if (te.flag == 3 && tt_score <= alpha) return tt_score;
            }
        }

        int static_eval = in_chk ? -INF : eval_stm(b);
        eval_stack[ply] = static_eval;
        int eval = static_eval;
        // Refine eval using TT score when bound agrees
        if (!in_chk && te.key == b.hash && std::abs(tt_score) < MATE_SCORE - MAX_PLY) {
            if (te.flag == 1 || (te.flag == 2 && tt_score > eval) || (te.flag == 3 && tt_score < eval))
                eval = tt_score;
        }
        bool improving = !in_chk && ply >= 2 && eval_stack[ply - 2] != -INF && static_eval > eval_stack[ply - 2];

        // Internal Iterative Reduction (IIR) when no TT move at deeper nodes
        if (depth >= 4 && tt_move == 0 && !in_chk) --depth;

        // Reverse Futility Pruning (RFP) — tighter when not improving
        if (!is_pv && !in_chk && depth <= 7 && std::abs(beta) < MATE_SCORE - 100) {
            int margin = 80 * (depth - (improving ? 1 : 0));
            if (margin < 65) margin = 65;
            if (eval - margin >= beta) return eval;
        }

        // Razoring at shallow depth
        if (!is_pv && !in_chk && depth <= 3 && std::abs(alpha) < MATE_SCORE - 100) {
            if (eval + 260 * depth < alpha) {
                int q = qsearch(b, alpha, beta, ply);
                if (aborted) return 0;
                if (q <= alpha) return q;
            }
        }

        // Null-Move Pruning (NMP) with dynamic reduction
        if (allow_null && !is_pv && !in_chk && depth >= 3 && eval >= beta
            && static_eval >= beta - 25 * depth
            && std::abs(beta) < MATE_SCORE - 100 && b.has_non_pawn_material(b.side)) {
            int R = 3 + depth / 4 + std::min(3, (eval - beta) / 200);
            if (R > depth - 1) R = depth - 1;
            // Null move clears move_stack[ply]
            if (ply < MAX_PLY) move_stack[ply] = 0;
            Undo u;
            b.make_null(u);
            int sc = -negamax(b, depth - 1 - R, -beta, -beta + 1, ply + 1, false);
            b.unmake_null(u);
            if (aborted) return 0;
            if (sc >= beta) return sc >= MATE_SCORE - MAX_PLY ? beta : sc;
        }

        Move moves[256];
        int scores[256];
        int nm = b.generate_moves(moves, false);
        for (int i = 0; i < nm; ++i) scores[i] = score_move(b, moves[i], tt_move, ply);

        Move quiets_searched[64];
        int n_quiets = 0;

        int orig_alpha = alpha;
        int best_score = -INF;
        Move best_move = 0;
        int legal = 0;
        int lmp_limit = (3 + depth * depth) / (improving ? 1 : 2);

        for (int i = 0; i < nm; ++i) {
            int bi = i;
            for (int j = i + 1; j < nm; ++j) if (scores[j] > scores[bi]) bi = j;
            std::swap(moves[i], moves[bi]);
            std::swap(scores[i], scores[bi]);
            Move m = moves[i];
            bool quiet = !mv_is_capture(m) && !mv_promo(m);

            Undo u;
            if (!b.make_move(m, u)) continue;
            ++legal;

            bool gives_chk = b.in_check(b.side);

            // Late Move Pruning (LMP), Futility Pruning, and SEE Pruning
            if (!is_pv && !in_chk && !gives_chk && best_score > -MATE_SCORE + MAX_PLY) {
                if (quiet) {
                    if (depth <= 3 && legal > lmp_limit) {
                        b.unmake_move(m, u);
                        continue;
                    }
                    if (depth <= 3 && std::abs(alpha) < MATE_SCORE - 100 && static_eval + 120 * depth + 60 <= alpha) {
                        b.unmake_move(m, u);
                        continue;
                    }
                    if (depth <= 3 && legal > 2) {
                        b.unmake_move(m, u);
                        if (!b.see_ge(m, -40 * depth * depth)) continue;
                        if (!b.make_move(m, u)) continue;
                    }
                } else if (depth <= 4 && legal > 1 && !mv_promo(m)) {
                    b.unmake_move(m, u);
                    if (!b.see_ge(m, -80 * depth)) continue;
                    if (!b.make_move(m, u)) continue;
                }
            }
            if (ply < MAX_PLY) move_stack[ply] = m;

            int sc;
            int nd = depth - 1;
            if (legal == 1) {
                sc = -negamax(b, nd, -beta, -alpha, ply + 1, true);
            } else {
                int red = 0;
                if (depth >= 3 && legal >= 3 && quiet && !in_chk && !gives_chk) {
                    red = LMR_TABLE[std::min(depth, 63)][std::min(legal, 63)];
                    if (is_pv && red > 0) --red;
                    if (!improving && !is_pv) ++red;
                    // History-adjusted LMR: reduce good history moves less
                    int h_score = history[b.side ^ 1][mv_from(m)][mv_to(m)];
                    red -= h_score / 4096;
                    red = std::clamp(red, 0, nd - 1);
                }
                sc = -negamax(b, nd - red, -alpha - 1, -alpha, ply + 1, true);
                if (sc > alpha && red > 0 && !aborted)
                    sc = -negamax(b, nd, -alpha - 1, -alpha, ply + 1, true);
                if (sc > alpha && sc < beta && !aborted)
                    sc = -negamax(b, nd, -beta, -alpha, ply + 1, true);
            }

            b.unmake_move(m, u);
            if (aborted) return 0;

            if (sc > best_score) { best_score = sc; best_move = m; }
            if (sc > alpha) alpha = sc;
            if (alpha >= beta) {
                if (quiet) {
                    if (ply < MAX_PLY && killers[ply][0] != m) {
                        killers[ply][1] = killers[ply][0];
                        killers[ply][0] = m;
                    }
                    if (ply > 0 && ply < MAX_PLY && move_stack[ply - 1] != 0) {
                        Move pm = move_stack[ply - 1];
                        countermove[mv_piece(pm)][mv_to(pm)] = m;
                    }
                    int bonus = std::min(1600, depth * depth * 16);
                    int& h = history[b.side][mv_from(m)][mv_to(m)];
                    h += bonus - (h * bonus) / 16384;
                    // History malus for quiet moves that failed to cut off
                    for (int qi = 0; qi < n_quiets; ++qi) {
                        Move qm = quiets_searched[qi];
                        int& hq = history[b.side][mv_from(qm)][mv_to(qm)];
                        hq += -bonus - (hq * bonus) / 16384;
                    }
                }
                break;
            }
            if (quiet && n_quiets < 64) quiets_searched[n_quiets++] = m;
        }

        if (legal == 0) return in_chk ? (-MATE_SCORE + ply) : 0;

        U8 flag = (best_score <= orig_alpha) ? 3 : (best_score >= beta ? 2 : 1);
        if (te.key != b.hash || depth >= te.depth || flag == 1) {
            te.key = b.hash;
            te.score = int16_t(to_tt_score(best_score, ply));
            te.depth = int8_t(depth);
            te.flag = flag;
            te.move = best_move;
        }
        return best_score;
    }

    std::string extract_pv(Board b, int max_len = 8) {
        std::string pv;
        for (int i = 0; i < max_len; ++i) {
            TTEntry& te = tt[b.hash & tt_mask];
            if (te.key != b.hash || te.move == 0) break;
            Move moves[256];
            int nm = b.generate_moves(moves, false);
            bool found = false;
            for (int j = 0; j < nm; ++j) if (moves[j] == te.move) { found = true; break; }
            if (!found) break;
            Undo u;
            if (!b.make_move(te.move, u)) break;
            if (!pv.empty()) pv += ' ';
            pv += move_to_uci(te.move);
        }
        return pv;
    }

    Move search(Board& b, int max_depth, int movetime_ms, U64 node_limit = 0, bool silent = false) {
        nodes = 0;
        aborted = false;
        max_nodes = node_limit;
        use_time = (movetime_ms > 0);
        auto t0 = std::chrono::steady_clock::now();
        deadline = t0 + std::chrono::milliseconds(movetime_ms);

        // Soft decay history between searches
        for (int c = 0; c < 2; ++c)
            for (int i = 0; i < 64; ++i)
                for (int j = 0; j < 64; ++j)
                    history[c][i][j] >>= 1;
        std::memset(killers, 0, sizeof(killers));

        Move moves[256];
        int nm = b.generate_moves(moves, false);
        Move best_move = 0;
        int best_score = 0;
        for (int i = 0; i < nm; ++i) {
            Undo u;
            if (b.make_move(moves[i], u)) { best_move = moves[i]; b.unmake_move(moves[i], u); break; }
        }
        if (!best_move) return 0;

        for (int d = 1; d <= max_depth; ++d) {
            int alpha = -INF, beta = INF, delta = 45;
            if (d >= 4 && std::abs(best_score) < MATE_SCORE - 100) {
                alpha = std::max(-INF, best_score - delta);
                beta  = std::min( INF, best_score + delta);
            }

            int sc = 0;
            while (true) {
                sc = negamax(b, d, alpha, beta, 0, false);
                if (aborted) break;
                if (sc <= alpha) { alpha = std::max(-INF, alpha - delta); delta *= 2; }
                else if (sc >= beta) { beta = std::min(INF, beta + delta); delta *= 2; }
                else break;
            }
            if (aborted) break;
            best_score = sc;
            TTEntry& te = tt[b.hash & tt_mask];
            if (te.key == b.hash && te.move != 0) best_move = te.move;

            if (!silent) {
                double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
                U64 nps = ms > 0.001 ? U64(nodes * 1000.0 / ms) : 0;
                std::string pv = extract_pv(b, 8);
                if (std::abs(best_score) > MATE_SCORE - MAX_PLY) {
                    int mply = MATE_SCORE - std::abs(best_score);
                    int mm = (mply + 1) / 2;
                    if (best_score < 0) mm = -mm;
                    std::cout << "info depth " << d << " score mate " << mm
                              << " nodes " << nodes << " nps " << nps
                              << " time " << int(ms) << " pv " << pv << std::endl;
                } else {
                    std::cout << "info depth " << d << " score cp " << best_score
                              << " nodes " << nodes << " nps " << nps
                              << " time " << int(ms) << " pv " << pv << std::endl;
                }
            }
            if (std::abs(best_score) > MATE_SCORE - MAX_PLY) break;
        }
        return best_move;
    }
};

U64 perft(Board& b, int depth) {
    if (depth == 0) return 1;
    Move moves[256];
    int nm = b.generate_moves(moves, false);
    U64 total = 0;
    for (int i = 0; i < nm; ++i) {
        Undo u;
        if (!b.make_move(moves[i], u)) continue;
        total += (depth == 1) ? 1 : perft(b, depth - 1);
        b.unmake_move(moves[i], u);
    }
    return total;
}

Move parse_uci_move(const Board& b, const std::string& uci) {
    if (uci.size() < 4) return 0;
    Move moves[256];
    int nm = b.generate_moves(moves, false);
    for (int i = 0; i < nm; ++i) {
        if (move_to_uci(moves[i]) == uci) return moves[i];
    }
    return 0;
}

} // namespace ag

int main(int argc, char** argv) {
    using namespace ag;
    std::ios::sync_with_stdio(false);
    std::cin.tie(nullptr);
    init_tables();

    Board board;
    board.set_fen("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1");
    Searcher searcher(32);

    // Optional CLI args: --model path --nn-weight 25
    std::string model_path;
    for (int i = 1; i + 1 < argc; ++i) {
        std::string a = argv[i];
        if (a == "--model") model_path = argv[++i];
        else if (a == "--nn-weight") searcher.nn_weight = std::clamp(std::atoi(argv[++i]), 0, 100);
        else if (a == "--hash") searcher.set_hash_mb(std::atoi(argv[++i]));
    }
    if (!model_path.empty()) {
        if (G_NNUE.load(model_path)) {
            board.refresh_acc();
        } else {
            searcher.nn.load(model_path);
        }
    }

    std::string line;
    while (std::getline(std::cin, line)) {
        if (line.empty()) continue;
        std::istringstream ss(line);
        std::string cmd;
        ss >> cmd;

        if (cmd == "uci") {
            std::cout << "id name Astro Gambit 1 NNUE (C++20 AVX-512)\n"
                      << "id author Astro Gambit\n"
                      << "option name Hash type spin default 32 min 4 max 256\n"
                      << "option name NNWeight type spin default " << searcher.nn_weight << " min 0 max 100\n"
                      << "option name ModelPath type string default \n"
                      << "uciok\n" << std::flush;
        } else if (cmd == "isready") {
            std::cout << "readyok\n" << std::flush;
        } else if (cmd == "ucinewgame") {
            searcher.clear();
        } else if (cmd == "setoption") {
            std::string tok, name, val;
            ss >> tok; // name
            while (ss >> tok && tok != "value") { if (!name.empty()) name += ' '; name += tok; }
            std::getline(ss, val);
            if (!val.empty() && val[0] == ' ') val.erase(0, 1);
            if (name == "Hash") searcher.set_hash_mb(std::atoi(val.c_str()));
            else if (name == "NNWeight") searcher.nn_weight = std::clamp(std::atoi(val.c_str()), 0, 100);
            else if (name == "ModelPath") {
                bool ok = G_NNUE.load(val);
                if (ok) board.refresh_acc();
                else ok = searcher.nn.load(val);
                std::cout << "info string model " << (ok ? "loaded: " : "failed: ") << val << "\n" << std::flush;
            }
        } else if (cmd == "position") {
            std::string tok;
            ss >> tok;
            if (tok == "startpos") {
                board.set_fen("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1");
                ss >> tok; // maybe "moves"
            } else if (tok == "fen") {
                std::string fen;
                while (ss >> tok && tok != "moves") { if (!fen.empty()) fen += ' '; fen += tok; }
                board.set_fen(fen);
            }
            if (tok == "moves") {
                while (ss >> tok) {
                    Move m = parse_uci_move(board, tok);
                    if (!m) break;
                    Undo u;
                    board.make_move(m, u);
                }
            }
        } else if (cmd == "go") {
            int depth = 64, movetime = 0;
            int wtime = 0, btime = 0, winc = 0, binc = 0;
            U64 nodes = 0;
            std::string tok;
            while (ss >> tok) {
                if (tok == "depth") ss >> depth;
                else if (tok == "movetime") ss >> movetime;
                else if (tok == "nodes") ss >> nodes;
                else if (tok == "wtime") ss >> wtime;
                else if (tok == "btime") ss >> btime;
                else if (tok == "winc") ss >> winc;
                else if (tok == "binc") ss >> binc;
            }
            if (movetime == 0 && (wtime > 0 || btime > 0)) {
                int t = (board.side == WHITE) ? wtime : btime;
                int inc = (board.side == WHITE) ? winc : binc;
                movetime = std::max(20, t / 25 + inc / 2);
            }
            Move best = searcher.search(board, depth, movetime, nodes, false);
            std::cout << "bestmove " << move_to_uci(best) << "\n" << std::flush;
        } else if (cmd == "perft") {
            int depth = 1;
            ss >> depth;
            auto t0 = std::chrono::steady_clock::now();
            U64 nodes = perft(board, depth);
            double s = std::chrono::duration<double>(std::chrono::steady_clock::now() - t0).count();
            std::cout << "perft " << depth << " nodes " << nodes << " time " << s
                      << " nps " << (s > 0 ? U64(nodes / s) : 0) << "\n" << std::flush;
        } else if (cmd == "eval") {
            int pe = board.pesto_white_cp();
            int nn_cp = 0;
            if (G_NNUE.loaded) {
                int s = board.acc_stack[board.acc_ply].evaluate_stm(board.side, popcount(board.occ));
                nn_cp = (board.side == WHITE) ? s : -s;
            } else if (searcher.nn.loaded) {
                nn_cp = searcher.nn.eval_white_cp(board);
            }
            std::cout << "eval pesto=" << pe << " nn=" << nn_cp
                      << " nnue=" << (G_NNUE.loaded ? 1 : 0)
                      << " nn_weight=" << searcher.nn_weight << "\n" << std::flush;
        } else if (cmd == "quit") {
            break;
        }
    }
    return 0;
}

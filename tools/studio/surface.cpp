// Local-space muscle volumes, combined with smooth minimums and meshed using
// surface nets. Input rows: centre, three orthonormal axes, radii, blend
// distance, activity.
#include <algorithm>
#include <array>
#include <cmath>
#include <vector>
using V = std::array<float, 3>;
struct Sample {
  float d = 1, heat = 0;
  int index = -1;
};
struct Vertex {
  float x, y, z, heat;
};
using Face = std::array<int, 4>;
static std::vector<Vertex> vertices;
static std::vector<Face> faces;

extern "C" void surface(const float *rows, int count, float step,
                        Vertex **verts, int *nv, Face **quads, int *nf) {
  V low{5, 5, 5}, high{-5, -5, -5};
  std::vector<V> bounds(count);
  for (int i = 0; i < count; i++) {
    const float *a = rows + 17 * i;
    for (int j = 0; j < 3; j++) {
      float r = 0;
      for (int k = 0; k < 3; k++) {
        float t = a[3 + 3 * k + j] * a[12 + k];
        r += t * t;
      }
      bounds[i][j] = sqrtf(r) + a[15] + step * 3;
      low[j] = std::min(low[j], a[j] - bounds[i][j]);
      high[j] = std::max(high[j], a[j] + bounds[i][j]);
    }
  }
  int n[3];
  for (int j = 0; j < 3; j++)
    n[j] = int(ceilf((high[j] - low[j]) / step)) + 2;
  int stride[] = {1, n[0], n[0] * n[1]};
  std::vector<Sample> field(stride[2] * n[2]);
  for (int i = 0; i < count; i++) {
    const float *a = rows + 17 * i;
    int l[3], h[3];
    float m[9];
    for (int j = 0; j < 3; j++) {
      l[j] = int((a[j] - bounds[i][j] - low[j]) / step);
      h[j] = int((a[j] + bounds[i][j] - low[j]) / step) + 1;
      for (int k = 0; k < 3; k++)
        m[3 * j + k] = a[3 + 3 * j + k] / a[12 + j];
    }
    float scale = std::min({a[12], a[13], a[14]});
    for (int z = l[2]; z < h[2]; z++)
      for (int y = l[1]; y < h[1]; y++) {
        float dy = low[1] + y * step - a[1], dz = low[2] + z * step - a[2];
        auto p = &field[z * stride[2] + y * stride[1]];
        for (int x = l[0]; x < h[0]; x++) {
          float dx = low[0] + x * step - a[0];
          float u = m[0] * dx + m[1] * dy + m[2] * dz;
          float v = m[3] * dx + m[4] * dy + m[5] * dz;
          float w = m[6] * dx + m[7] * dy + m[8] * dz;
          float d = (sqrtf(u * u + v * v + w * w) - 1) * scale;
          float t = std::clamp(.5f + .5f * (p[x].d - d) / a[15], 0.f, 1.f);
          p[x].d += (d - p[x].d - a[15] * (1 - t)) * t;
          p[x].heat += (a[16] - p[x].heat) * t;
        }
      }
  }
  vertices.clear();
  faces.clear();
  int off[] = {0,
               1,
               n[0],
               n[0] + 1,
               stride[2],
               stride[2] + 1,
               stride[2] + n[0],
               stride[2] + n[0] + 1};
  for (int z = 0; z < n[2] - 1; z++)
    for (int y = 0; y < n[1] - 1; y++)
      for (int x = 0; x < n[0] - 1; x++) {
        auto p = &field[z * stride[2] + y * stride[1] + x];
        if (p->d > step * 2)
          continue;
        int mask = 0;
        for (int i = 0; i < 8; i++)
          if (p[off[i]].d < 0)
            mask |= 1 << i;
        if (mask == 0 || mask == 255)
          continue;
        V a{};
        float heat = 0;
        int edges = 0;
        for (int k = 0; k < 3; k++)
          for (int i = 0; i < 8; i++) {
            int b = 1 << k, j = i | b;
            if ((i & b) || !(((mask >> i) ^ (mask >> j)) & 1))
              continue;
            Sample s = p[off[i]], t = p[off[j]];
            float f = s.d / (s.d - t.d);
            for (int c = 0; c < 3; c++)
              a[c] += float((i >> c) & 1);
            a[k] += f;
            heat += s.heat + (t.heat - s.heat) * f;
            edges++;
          }
        p->index = vertices.size();
        vertices.push_back({low[0] + step * (x + a[0] / edges),
                            low[1] + step * (y + a[1] / edges),
                            low[2] + step * (z + a[2] / edges), heat / edges});
        for (int k = 0; k < 3; k++)
          if ((mask ^ (mask >> (1 << k))) & 1) {
            int u = stride[(k + 1) % 3], v = stride[(k + 2) % 3];
            if (!(mask & 1))
              std::swap(u, v);
            if (x && y && z && p[-u].index >= 0 && p[-v].index >= 0 &&
                p[-u - v].index >= 0)
              faces.push_back(
                  {p->index, p[-u].index, p[-u - v].index, p[-v].index});
          }
      }
  *verts = vertices.data();
  *nv = vertices.size();
  *quads = faces.data();
  *nf = faces.size();
}

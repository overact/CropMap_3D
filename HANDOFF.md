# Handoff — wagga-crop-3d（2025-08 状态）

## 架构要点
- 类别注册表：src/crops/CropGeometryFactory.ts（CROP_CLASS_REGISTRY：7 类；MAP_LAYER_GROUPS=4 地图类，tree 默认关，maize/canola/pulses 仅目录）
- 实例管线：CropInstanceManager——全 AOI 215,941 丛（5km tile 99 个），海拔驱动步长/尺寸（丛高 alt/100，上限 150m 硬夹紧），贴地用烘焙 DTM 高程（无运行时采样）
- 悬停：PickingController.onHover（50ms 节流+120ms 宽限）→ pngDecode 无损解码 thematic（A=0 像素保 RGB）→ classTooltip（类别+面积+置信度）+ BoundaryHighlight（FTW field 多边形/泛洪连通块贴地描边）+ 右列 infoColumn（图例+读出）
- 深度策略：logarithmicDepthBuffer 开启；overlay ShaderMaterial 必须含 logdepthbuf chunk；贴地偏移 groundLift()=0.5×(terrainScale/8)
- 已删除：canopy 色块层（用户决定）；相机默认 regional-overview；mask 40%；3D 实例层默认关

## 数据管线（data-prep/.venv）
.venv/bin/python build_instance_placements.py   # 实例：focus 稠密+全AOI 泛洪基线
.venv/bin/python build_canopy_patches.py        # 已停用（色块层移除）

## 验证
npx tsc --noEmit && npx vitest run && npm run build && npm run test:e2e
# 远程预览： npx vite preview --host 0.0.0.0 --port 4173（vite.config 已放行 allowedHosts）

## 预算与已知边界
- 实例预算 220k（标准）/60k（低功耗）；LOW_POWER 关风摆
- mask 为 10m/像素栅格原生分辨率，边缘锯齿是数据精度
- 待办：BatchedMesh+LOD+BVH 迁移（用户参考 threejs webgl_batch_lod_bvh 例）；时序数据（2021 生长季 12 帧 RGB 最可行）

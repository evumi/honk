import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

/// Procedural Flat and original Plush Bloub avatar geometry and CoreGraphics
/// PNG renderer shared by iOS communication notifications and macOS unit tests.
/// Mirrors `app/src/bloub.ts` and `android/core/.../Bloub.kt`.
public enum Bloub {
    public static let defaultShape = "ghost"
    public static let defaultColor = "#6741d9"
    public static let defaultExpression = "curious"
    public static let scaleRatio = 0.36

    public struct ProjectedEye: Equatable, Sendable {
        public let a: Double
        public let b: Double
        public let c: Double
        public let d: Double
        public let tx: Double
        public let ty: Double
        public let w: Double
        public let h: Double
        public let alpha: Double
    }

    public struct Frame: Equatable, Sendable {
        public let radii: [Double]
        public let scale: Double
        public let color: String
        public let discColor: String
        public let eyeColor: String
        public let sleepy: Bool
        public let eyes: [ProjectedEye]
    }

    /// Resolves the effective expression for a notification from level & silence state.
    public static func notificationExpression(base: String, level: String, silenced: Bool) -> String {
        if level == "timeSensitive" && !silenced { return "surprised" }
        if silenced || level == "passive" { return "sleepy" }
        return BloubData.faces[base] != nil ? base : defaultExpression
    }

    /// Soft tinted circular disc & eye colour for a body hex.
    public static func colors(bodyHex: String) -> (disc: String, eye: String) {
        let (r, g, b) = parseHex(bodyHex)
        let lum = (0.299 * Double(r) + 0.587 * Double(g) + 0.114 * Double(b)) / 255.0
        if lum > 0.82 { return ("#2c2c2e", "#1c1c1e") }
        let t = 0.14
        let dr = Int((255.0 + Double(r - 255) * t).rounded())
        let dg = Int((255.0 + Double(g - 255) * t).rounded())
        let db = Int((255.0 + Double(b - 255) * t).rounded())
        return (String(format: "#%02x%02x%02x", dr, dg, db), "#ffffff")
    }

    /// 256-entry RGB velvet LUT matching the app's WGSL shader and Android `:core`.
    public static func tintLUT(bodyHex: String) -> [UInt8] {
        let (r, g, b) = parseHex(bodyHex)
        let tr = srgbToLin(Double(r) / 255.0)
        let tg = srgbToLin(Double(g) / 255.0)
        let tb = srgbToLin(Double(b) / 255.0)
        let mid = srgbToLin(0.55)
        var lut = [UInt8](repeating: 0, count: 768)
        for i in 0..<256 {
            let f = Double(i) / 255.0
            let shade = pow(srgbToLin(f) / mid, 0.6)
            let sheen = 0.08 * pow(max(0.0, (f - 0.55) / 0.45), 2.0)
            let targets = [tr, tg, tb]
            for ch in 0..<3 {
                let n = min(1.0, targets[ch] * shade)
                let s = linToSrgb(n + (1.0 - n) * sheen)
                lut[i * 3 + ch] = UInt8(max(0, min(255, Int((s * 255.0).rounded()))))
            }
        }
        return lut
    }

    /// Computes the static geometry frame for a shape/colour/expression at `size` px.
    public static func sample(shape: String, color: String, expression: String, size: Double) -> Frame {
        let shapeKey = BloubData.radii[shape] != nil ? shape : defaultShape
        let exprKey = BloubData.faces[expression] != nil ? expression : defaultExpression
        let radii = BloubData.radii[shapeKey] ?? [Double](repeating: 1.0, count: 64)
        let face = BloubData.faces[exprKey]!
        let offset = BloubData.eyeFit["\(shapeKey):\(exprKey)"] ?? (0.0, 0.0)
        let scale = size * scaleRatio
        let half = size / 2.0
        let palette = colors(bodyHex: color)
        let eyes = projectEyes(face: face, radii: radii, scale: scale, centerX: half, centerY: half, offsetX: offset.0, offsetY: offset.1)
        return Frame(
            radii: radii,
            scale: scale,
            color: color,
            discColor: palette.disc,
            eyeColor: palette.eye,
            sleepy: exprKey == "sleepy",
            eyes: eyes
        )
    }

    /// Renders a Flat or original Plush Bloub circular notification avatar to PNG bytes.
    public static func renderPNG(
        shape: String,
        color: String,
        expression: String,
        style: BloubStyle,
        size: Int = 120,
        level: String = "",
        silenced: Bool = false
    ) -> Data? {
        let shapeKey = BloubData.radii[shape] != nil ? shape : defaultShape
        let effectiveExpr = notificationExpression(base: expression, level: level, silenced: silenced)
        let frame = sample(shape: shapeKey, color: color, expression: effectiveExpr, size: Double(size))
        let cs = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
        guard let ctx = CGContext(
            data: nil,
            width: size,
            height: size,
            bitsPerComponent: 8,
            bytesPerRow: 0,
            space: cs,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ) else { return nil }

        // Flip to top-left origin so all coordinates match Canvas 2D / Android Canvas directly.
        ctx.translateBy(x: 0, y: CGFloat(size))
        ctx.scaleBy(x: 1, y: -1)

        let rect = CGRect(x: 0, y: 0, width: size, height: size)
        ctx.addEllipse(in: rect)
        ctx.clip()
        ctx.setFillColor(cgColor(frame.discColor, space: cs))
        ctx.fill(rect)

        let plushImg: CGImage? = style == .plush ? loadTintedPlush(shape: shapeKey, hex: frame.color) : nil
        if let plushImg {
            // Draw upright into flipped context.
            ctx.saveGState()
            ctx.translateBy(x: 0, y: CGFloat(size))
            ctx.scaleBy(x: 1, y: -1)
            ctx.interpolationQuality = .high
            ctx.draw(plushImg, in: rect)
            ctx.restoreGState()
            drawPlushOverlay(ctx: ctx, size: Double(size), frame: frame, space: cs)
        } else {
            drawFlatBodyAndEyes(ctx: ctx, size: Double(size), frame: frame, space: cs)
        }

        guard let image = ctx.makeImage() else { return nil }
        let out = NSMutableData()
        guard let dest = CGImageDestinationCreateWithData(out, UTType.png.identifier as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(dest, image, nil)
        guard CGImageDestinationFinalize(dest) else { return nil }
        return out as Data
    }

    // MARK: - Drawing

    private static func drawFlatBodyAndEyes(ctx: CGContext, size: Double, frame: Frame, space: CGColorSpace) {
        let path = bodyPath(radii: frame.radii, centerX: size / 2.0, centerY: size / 2.0, scale: frame.scale)
        ctx.addPath(path)
        ctx.setFillColor(cgColor(frame.color, space: space))
        ctx.fillPath()

        ctx.saveGState()
        ctx.addPath(path)
        ctx.clip()
        let eyeCol = cgColor(frame.eyeColor, space: space)
        for e in frame.eyes where e.alpha > 0.01 {
            ctx.saveGState()
            ctx.setAlpha(CGFloat(e.alpha))
            ctx.concatenate(CGAffineTransform(a: e.a, b: e.b, c: e.c, d: e.d, tx: e.tx, ty: e.ty))
            let hw = max(e.w, 0.01) / 2.0
            let hh = max(e.h, 0.01) / 2.0
            let rad = min(hw, hh)
            let pill = CGPath(roundedRect: CGRect(x: -hw, y: -hh, width: hw * 2.0, height: hh * 2.0), cornerWidth: rad, cornerHeight: rad, transform: nil)
            ctx.addPath(pill)
            ctx.setFillColor(eyeCol)
            ctx.fillPath()
            ctx.restoreGState()
        }
        ctx.restoreGState()
        if frame.sleepy {
            let (r, g, b) = parseHex(frame.color)
            let lum = (0.299 * Double(r) + 0.587 * Double(g) + 0.114 * Double(b)) / 255.0
            drawSleepZs(ctx: ctx, size: size, frame: frame, lum: lum, space: space)
        }
    }

    private static func drawSleepZs(ctx: CGContext, size: Double, frame: Frame, lum: Double, space: CGColorSpace) {
        let half = size / 2.0
        let zs: [(Double, Double, Double, Double)] = [
            (half + 0.56 * frame.scale, half - 0.72 * frame.scale, 0.15 * frame.scale, 0.92),
            (half + 0.76 * frame.scale, half - 0.92 * frame.scale, 0.21 * frame.scale, 0.78),
        ]
        let zCol = cgColor(lum > 0.82 ? "#ffffff" : frame.color, space: space)
        let zHalo = cgColor(frame.discColor, space: space)
        ctx.setLineCap(.round)
        ctx.setLineJoin(.round)
        for (zx, zy, zsSize, alpha) in zs {
            let zr = zsSize / 2.0
            let lw = max(1.3, zsSize * 0.24)
            let drawZ = {
                ctx.move(to: CGPoint(x: zx - zr, y: zy - zr))
                ctx.addLine(to: CGPoint(x: zx + zr, y: zy - zr))
                ctx.addLine(to: CGPoint(x: zx - zr, y: zy + zr))
                ctx.addLine(to: CGPoint(x: zx + zr, y: zy + zr))
                ctx.strokePath()
            }
            ctx.saveGState()
            ctx.setAlpha(CGFloat(alpha * 0.85))
            ctx.setStrokeColor(zHalo)
            ctx.setLineWidth(CGFloat(lw * 1.85))
            drawZ()
            ctx.restoreGState()

            ctx.saveGState()
            ctx.setAlpha(CGFloat(alpha))
            ctx.setStrokeColor(zCol)
            ctx.setLineWidth(CGFloat(lw))
            drawZ()
            ctx.restoreGState()
        }
    }

    private static func drawPlushOverlay(ctx: CGContext, size: Double, frame: Frame, space: CGColorSpace) {
        let (r, g, b) = parseHex(frame.color)
        let lum = (0.299 * Double(r) + 0.587 * Double(g) + 0.114 * Double(b)) / 255.0

        if frame.sleepy {
            let stitch = cgColor(lum < 0.24 ? "#f4f0e8" : "#1c1a1d", space: space)
            for e in frame.eyes where e.alpha > 0.01 {
                ctx.saveGState()
                ctx.setAlpha(CGFloat(e.alpha))
                ctx.concatenate(CGAffineTransform(a: e.a, b: e.b, c: e.c, d: e.d, tx: e.tx, ty: e.ty))
                let hw = max(e.w, 0.01) * 0.72
                ctx.setStrokeColor(stitch)
                ctx.setLineWidth(CGFloat(max(1.3, e.w * 0.24)))
                ctx.setLineCap(.round)
                ctx.move(to: CGPoint(x: -hw, y: 0))
                ctx.addQuadCurve(to: CGPoint(x: hw, y: 0), control: CGPoint(x: 0, y: hw * 1.15))
                ctx.strokePath()
                ctx.restoreGState()
            }
            drawSleepZs(ctx: ctx, size: size, frame: frame, lum: lum, space: space)
        } else {
            let shadowOffY = max(0.8, size * 0.016)
            let shadowCol = CGColor(colorSpace: space, components: [18.0 / 255.0, 12.0 / 255.0, 28.0 / 255.0, 1.0])!
            let topCol = cgColor(lum > 0.82 ? "#3a3840" : "#ffffff", space: space)
            let midCol = cgColor(lum > 0.82 ? "#28262e" : "#faf7f0", space: space)
            let botCol = cgColor(lum > 0.82 ? "#18171c" : "#e2dbd0", space: space)
            let gradient = CGGradient(colorsSpace: space, colors: [topCol, midCol, botCol] as CFArray, locations: [0.0, 0.55, 1.0])!

            for e in frame.eyes where e.alpha > 0.01 {
                let hw = max(e.w, 0.01) / 2.0
                let hh = max(e.h, 0.01) / 2.0
                let rad = min(hw, hh)

                // Two-layer soft cast shadow onto the plush fur.
                for (alphaK, offK, scaleW, scaleH) in [(0.16, 1.15, 1.12, 1.08), (0.20, 0.60, 1.03, 1.02)] {
                    ctx.saveGState()
                    ctx.setAlpha(CGFloat(e.alpha * alphaK))
                    ctx.concatenate(CGAffineTransform(a: e.a, b: e.b, c: e.c, d: e.d, tx: e.tx, ty: e.ty + shadowOffY * offK))
                    let rW = hw * scaleW
                    let rH = hh * scaleH
                    let p = CGPath(roundedRect: CGRect(x: -rW, y: -rH, width: rW * 2.0, height: rH * 2.0), cornerWidth: min(rW, rH), cornerHeight: min(rW, rH), transform: nil)
                    ctx.addPath(p)
                    ctx.setFillColor(shadowCol)
                    ctx.fillPath()
                    ctx.restoreGState()
                }

                // Warm 3D felt pill capsule.
                ctx.saveGState()
                ctx.setAlpha(CGFloat(e.alpha))
                ctx.concatenate(CGAffineTransform(a: e.a, b: e.b, c: e.c, d: e.d, tx: e.tx, ty: e.ty))
                let pill = CGPath(roundedRect: CGRect(x: -hw, y: -hh, width: hw * 2.0, height: hh * 2.0), cornerWidth: rad, cornerHeight: rad, transform: nil)
                ctx.addPath(pill)
                ctx.clip()
                ctx.drawLinearGradient(gradient, start: CGPoint(x: -hw, y: -hh), end: CGPoint(x: hw, y: hh), options: [.drawsBeforeStartLocation, .drawsAfterEndLocation])
                ctx.restoreGState()
            }
        }
    }

    private static func loadTintedPlush(shape: String, hex: String) -> CGImage? {
        guard BloubData.plushShapes.contains(shape),
              let url = Bundle.module.url(forResource: shape, withExtension: "png", subdirectory: "Plush"),
              let src = CGImageSourceCreateWithURL(url as CFURL, nil),
              let img = CGImageSourceCreateImageAtIndex(src, 0, nil) else { return nil }
        let w = img.width
        let h = img.height
        let cs = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
        guard let ctx = CGContext(
            data: nil, width: w, height: h,
            bitsPerComponent: 8, bytesPerRow: w * 4,
            space: cs,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ), let raw = ctx.data else { return nil }
        ctx.draw(img, in: CGRect(x: 0, y: 0, width: w, height: h))
        let buf = raw.bindMemory(to: UInt8.self, capacity: w * h * 4)
        let lut = tintLUT(bodyHex: hex)
        let pixelCount = w * h
        for i in 0..<pixelCount {
            let idx = i * 4
            let a = Int(buf[idx + 3])
            if a == 0 { continue }
            let premul = Int(buf[idx])
            let g = min(255, (premul * 255 + a / 2) / a)
            let o = g * 3
            let r = (Int(lut[o]) * a + 127) / 255
            let gg = (Int(lut[o + 1]) * a + 127) / 255
            let b = (Int(lut[o + 2]) * a + 127) / 255
            buf[idx] = UInt8(r)
            buf[idx + 1] = UInt8(gg)
            buf[idx + 2] = UInt8(b)
        }
        return ctx.makeImage()
    }

    // MARK: - Math

    private static func bodyPath(radii: [Double], centerX: Double, centerY: Double, scale: Double) -> CGPath {
        let n = radii.count
        var xs = [Double](repeating: 0, count: n)
        var ys = [Double](repeating: 0, count: n)
        for i in 0..<n {
            let a = Double(i) / Double(n) * Double.pi * 2.0
            let r = radii[i]
            xs[i] = centerX + r * cos(a) * scale
            ys[i] = centerY + r * sin(a) * scale
        }
        let path = CGMutablePath()
        path.move(to: CGPoint(x: xs[0], y: ys[0]))
        let t = 1.0 / 6.0
        for i in 0..<n {
            let p0 = (i - 1 + n) % n
            let p1 = i
            let p2 = (i + 1) % n
            let p3 = (i + 2) % n
            path.addCurve(
                to: CGPoint(x: xs[p2], y: ys[p2]),
                control1: CGPoint(x: xs[p1] + (xs[p2] - xs[p0]) * t, y: ys[p1] + (ys[p2] - ys[p0]) * t),
                control2: CGPoint(x: xs[p2] - (xs[p3] - xs[p1]) * t, y: ys[p2] - (ys[p3] - ys[p1]) * t)
            )
        }
        path.closeSubpath()
        return path
    }

    private static func projectEyes(
        face: BloubData.FaceSpec,
        radii: [Double],
        scale: Double,
        centerX: Double,
        centerY: Double,
        offsetX: Double,
        offsetY: Double
    ) -> [ProjectedEye] {
        let tau = Double.pi * 2.0
        var fwd = (0.0, 0.0, 1.0)
        var right = (1.0, 0.0, 0.0)
        var down = (0.0, 1.0, 0.0)
        (fwd, right) = rotatePair(fwd, right, face.yaw * Double.pi / 180.0)
        (down, fwd) = rotatePair(down, fwd, face.pitch * Double.pi / 180.0)
        (right, down) = rotatePair(right, down, face.roll * Double.pi / 180.0)

        let step = tau / Double(radii.count)
        let specs = [face.left, face.right]
        var raw: [(x: Double, y: Double, a: Double, b: Double, c: Double, d: Double, depth: Double, spec: BloubData.EyeSpec)] = []
        var spanSum = 0.0

        for idx in 0..<2 {
            let side = idx == 0 ? -1.0 : 1.0
            let (pos, tangentX) = rotatePair(fwd, right, face.split * side * Double.pi / 180.0)
            let spec = specs[idx]
            let tilt = spec.tilt * Double.pi / 180.0
            let ct = cos(tilt)
            let st = sin(tilt)
            let a = tangentX.0 * ct + down.0 * st
            let b = tangentX.1 * ct + down.1 * st
            let c = -tangentX.0 * st + down.0 * ct
            let d = -tangentX.1 * st + down.1 * ct
            var ex = pos.0 * scale
            var ey = pos.1 * scale
            let ang = atan2(ey, ex)
            let fit = (radiusAtAngle(radii, ang - step) + 2.0 * radiusAtAngle(radii, ang) + radiusAtAngle(radii, ang + step)) / 4.0
            ex *= fit
            ey *= fit
            let shortSide = min(spec.w, spec.h)
            spanSum += abs(a) * (spec.w - shortSide) + abs(c) * (spec.h - shortSide) + shortSide * hypot(a, c)
            raw.append((ex, ey, a, b, c, d, pos.2, spec))
        }

        let sepAlpha = eyeAlpha(min(raw[0].depth, raw[1].depth))
        let push = max(0.0, ((spanSum / 2.0 + 0.02) * scale - (raw[1].x - raw[0].x)) / 2.0) * sepAlpha
        raw[0].x -= push
        raw[1].x += push

        var out: [ProjectedEye] = []
        for r in raw {
            let alpha = eyeAlpha(r.depth)
            if alpha <= 0.0 { continue }
            let open = 0.06 + 0.94 * max(0.0, min(1.0, r.spec.open))
            out.append(ProjectedEye(
                a: r.a,
                b: r.b * open,
                c: r.c,
                d: r.d * open,
                tx: centerX + r.x + offsetX * scale,
                ty: centerY + r.y + offsetY * scale,
                w: r.spec.w * scale,
                h: r.spec.h * scale,
                alpha: alpha
            ))
        }
        return out
    }

    private static func radiusAtAngle(_ radii: [Double], _ angle: Double) -> Double {
        let n = radii.count
        let tau = Double.pi * 2.0
        var frac = angle.truncatingRemainder(dividingBy: tau) / tau
        if frac < 0 { frac += 1.0 }
        let pos = frac * Double(n)
        let i = Int(floor(pos))
        let t = pos - Double(i)
        let a = radii[i % n]
        let b = radii[(i + 1) % n]
        return a + (b - a) * t
    }

    private static func rotatePair(_ u: (Double, Double, Double), _ v: (Double, Double, Double), _ rad: Double) -> ((Double, Double, Double), (Double, Double, Double)) {
        let c = cos(rad)
        let s = sin(rad)
        return (
            (u.0 * c + v.0 * s, u.1 * c + v.1 * s, u.2 * c + v.2 * s),
            (v.0 * c - u.0 * s, v.1 * c - u.1 * s, v.2 * c - u.2 * s)
        )
    }

    private static func eyeAlpha(_ depth: Double) -> Double {
        max(0.0, min(1.0, (depth - 0.02) / 0.1))
    }

    private static func srgbToLin(_ c: Double) -> Double {
        c <= 0.04045 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4)
    }

    private static func linToSrgb(_ c: Double) -> Double {
        c <= 0.0031308 ? c * 12.92 : 1.055 * pow(max(c, 0.0), 1.0 / 2.4) - 0.055
    }

    private static func parseHex(_ hex: String) -> (Int, Int, Int) {
        let s = hex.hasPrefix("#") ? String(hex.dropFirst()) : hex
        let v = UInt64(s, radix: 16) ?? 0
        return (Int((v >> 16) & 255), Int((v >> 8) & 255), Int(v & 255))
    }

    private static func cgColor(_ hex: String, space: CGColorSpace) -> CGColor {
        let (r, g, b) = parseHex(hex)
        return CGColor(colorSpace: space, components: [CGFloat(r) / 255.0, CGFloat(g) / 255.0, CGFloat(b) / 255.0, 1.0])!
    }
}

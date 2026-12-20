import Foundation
import Testing
@testable import HonkKit

@Suite struct BloubTests {
    private func loadVectors() throws -> [String: Any] {
        var url = URL(fileURLWithPath: #filePath)
        for _ in 0..<5 { url.deleteLastPathComponent() }
        let data = try Data(contentsOf: url.appendingPathComponent("app/src/bloub.vector.json"))
        return try #require(try JSONSerialization.jsonObject(with: data) as? [String: Any])
    }

    @Test func avatarParsingAndRoundTrip() {
        #expect(Avatar("bloub:ghost:#6741d9:curious") == .bloub(shape: "ghost", color: "#6741d9", expression: "curious", style: .flat))
        #expect(Avatar("bloub:ghost:#6741d9:curious").stringValue == "bloub:ghost:#6741d9:curious")
        #expect(Avatar("bloub:octopus:#0a6ed1:happy:plush") == .bloub(shape: "octopus", color: "#0a6ed1", expression: "happy", style: .plush))
        #expect(Avatar("bloub:octopus:#0a6ed1:happy:plush").stringValue == "bloub:octopus:#0a6ed1:happy:plush")
        #expect(Avatar("bloub:cloud:#1a9e6e:wary:flat") == .bloub(shape: "cloud", color: "#1a9e6e", expression: "wary", style: .flat))
        #expect(Avatar("bloub:unknown:#e5484d:happy:plush") == .bloub(shape: "ghost", color: "#e5484d", expression: "happy", style: .plush))
        #expect(Avatar("bloub:triangle:#f08a24:nope") == .bloub(shape: "triangle", color: "#f08a24", expression: "curious", style: .flat))
        #expect(Avatar("bloub:ghost:badhex:curious") == .default)
        #expect(Avatar("bloub:ghost:#6741d9:curious:glossy") == .default)
    }

    @Test func geometryMatchesSharedVectors() throws {
        let j = try loadVectors()
        let cases = try #require(j["cases"] as? [[String: Any]])
        for c in cases {
            let shape = c["shape"] as! String
            let expr = c["expression"] as! String
            let color = c["color"] as! String
            let size = (c["size"] as! NSNumber).doubleValue
            let f = Bloub.sample(shape: shape, color: color, expression: expr, size: size)
            #expect(f.discColor == c["discColor"] as! String)
            #expect(f.eyeColor == c["eyeColor"] as! String)
            let p0 = c["p0"] as! [NSNumber]
            let p16 = c["p16"] as! [NSNumber]
            let half = size / 2.0
            #expect(abs((half + f.radii[0] * f.scale) - p0[0].doubleValue) < 1e-3)
            #expect(abs((half + f.radii[16] * f.scale) - p16[1].doubleValue) < 1e-3)

            let eyes = c["eyes"] as! [[String: NSNumber]]
            #expect(f.eyes.count == eyes.count)
            for (got, want) in zip(f.eyes, eyes) {
                #expect(abs(got.a - want["a"]!.doubleValue) < 1e-3)
                #expect(abs(got.b - want["b"]!.doubleValue) < 1e-3)
                #expect(abs(got.c - want["c"]!.doubleValue) < 1e-3)
                #expect(abs(got.d - want["d"]!.doubleValue) < 1e-3)
                #expect(abs(got.tx - want["tx"]!.doubleValue) < 2e-2)
                #expect(abs(got.ty - want["ty"]!.doubleValue) < 2e-2)
                #expect(abs(got.w - want["w"]!.doubleValue) < 1e-2)
                #expect(abs(got.h - want["h"]!.doubleValue) < 1e-2)
            }
        }
    }

    @Test func linkageAndPlushLUTMatchSharedVectors() throws {
        let j = try loadVectors()
        let linkage = try #require(j["linkage"] as? [[String: Any]])
        for l in linkage {
            let got = Bloub.notificationExpression(
                base: l["base"] as! String,
                level: l["level"] as! String,
                silenced: l["silenced"] as! Bool
            )
            #expect(got == l["expected"] as! String)
        }
        let tint = try #require(j["tint"] as? [[String: Any]])
        for t in tint {
            let lut = Bloub.tintLUT(bodyHex: t["color"] as! String)
            let g = (t["gray"] as! NSNumber).intValue
            let rgb = (t["rgb"] as! [NSNumber]).map(\.intValue)
            #expect([Int(lut[g * 3]), Int(lut[g * 3 + 1]), Int(lut[g * 3 + 2])] == rgb)
        }
    }

    @Test func rendersFlatAndPlushPNGsWithExpressionLinkage() throws {
        let pngSig: [UInt8] = [0x89, 0x50, 0x4E, 0x47]
        let flat = try #require(Bloub.renderPNG(shape: "ghost", color: "#6741d9", expression: "curious", style: .flat, size: 120))
        let plush = try #require(Bloub.renderPNG(shape: "ghost", color: "#6741d9", expression: "curious", style: .plush, size: 120))
        let urgent = try #require(Bloub.renderPNG(shape: "ghost", color: "#6741d9", expression: "curious", style: .plush, size: 120, level: "timeSensitive", silenced: false))
        let sleepy = try #require(Bloub.renderPNG(shape: "ghost", color: "#6741d9", expression: "curious", style: .plush, size: 120, level: "active", silenced: true))

        for data in [flat, plush, urgent, sleepy] {
            #expect([UInt8](data.prefix(4)) == pngSig)
            #expect(data.count > 500)
        }
        #expect(flat != plush, "plush texture must be bundled and distinct from flat vector")
        #expect(plush != urgent, "timeSensitive must override expression to surprised")
        #expect(plush != sleepy, "silenced must override expression to sleepy")

        // Flat sleepy draws sleepy eyes + Zs distinct from normal flat; unknown shape + .plush falls back to plush ghost.
        let flatSleepy = try #require(Bloub.renderPNG(shape: "ghost", color: "#6741d9", expression: "curious", style: .flat, size: 120, level: "active", silenced: true))
        let unknownPlush = try #require(Bloub.renderPNG(shape: "unknown", color: "#6741d9", expression: "curious", style: .plush, size: 120))
        #expect(flatSleepy != flat)
        #expect(unknownPlush == plush)

        // Every bundled plush shape renders cleanly.
        for shape in BloubData.plushShapes {
            let p = try #require(Bloub.renderPNG(shape: shape, color: "#0a6ed1", expression: "happy", style: .plush, size: 120))
            #expect([UInt8](p.prefix(4)) == pngSig)
        }
    }
}

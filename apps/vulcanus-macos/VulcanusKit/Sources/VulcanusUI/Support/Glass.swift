import SwiftUI

extension View {
    /// Liquid Glass on macOS 26 and later; the closest system material before that.
    @ViewBuilder
    func glassSurface<S: Shape>(in shape: S, tint: Color? = nil, interactive: Bool = false) -> some View {
        if #available(macOS 26, *) {
            self.glassEffect(Glass.regular.tint(tint).interactive(interactive), in: shape)
        } else {
            self.background(.regularMaterial, in: shape)
                .overlay(shape.stroke(.separator, lineWidth: 0.5))
        }
    }

    /// A glass button on macOS 26 (prominent ones take `tint`); bordered before that.
    @ViewBuilder
    func glassButton(prominent: Bool = false, tint: Color? = nil) -> some View {
        if #available(macOS 26, *) {
            if prominent {
                self.buttonStyle(.glassProminent).tint(tint)
            } else {
                self.buttonStyle(.glass)
            }
        } else if prominent {
            self.buttonStyle(.borderedProminent).tint(tint)
        } else {
            self.buttonStyle(.bordered)
        }
    }

    /// Lets neighbouring glass shapes blend and morph into each other on macOS 26.
    @ViewBuilder
    func glassGroup(spacing: CGFloat = 8) -> some View {
        if #available(macOS 26, *) {
            GlassEffectContainer(spacing: spacing) { self }
        } else {
            self
        }
    }

    /// A board card in tinted Liquid Glass: the tint is strong enough that text on it stays crisp,
    /// while the photograph behind still shows faintly through and the edge catches the light.
    /// Before macOS 26, the tint as a near-solid fill with a soft highlight along the edge.
    func tintedGlassCard(_ tint: Color, strength: Double, radius: CGFloat) -> some View {
        background {
            let shape = RoundedRectangle(cornerRadius: radius, style: .continuous)
            Group {
                if #available(macOS 26, *), !GlassDebug.fallback {
                    Color.clear.glassEffect(Glass.regular.tint(tint.opacity(strength)), in: shape)
                } else {
                    shape.fill(tint.opacity(min(1, strength + 0.1)))
                        .overlay(shape.strokeBorder(LinearGradient(colors: [.white.opacity(0.5), .white.opacity(0.08)], startPoint: .top, endPoint: .bottom), lineWidth: 1))
                }
            }
            .shadow(color: Brand.shadow.opacity(0.10), radius: 1.5, y: 1)
            .shadow(color: Brand.shadow.opacity(0.14), radius: 16, y: 8)
            // Decoration only: the card's edge never catches clicks meant for a neighbor.
            .allowsHitTesting(false)
        }
    }
}

enum GlassDebug {
    #if DEBUG
        /// `VULCANUS_NO_GLASS=1` draws the pre-macOS 26 look, which (unlike Liquid Glass) shows in snapshots.
        static let fallback = ProcessInfo.processInfo.environment["VULCANUS_NO_GLASS"] == "1"
    #else
        static let fallback = false
    #endif
}

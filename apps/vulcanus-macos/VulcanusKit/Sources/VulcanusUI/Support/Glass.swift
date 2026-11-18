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

    /// A board card with a Liquid Glass rim: the glass shows only as a thin edge (picking up the
    /// photograph behind it) around a solid panel in the card's tone, so text stays crisp.
    /// Before macOS 26 the rim is a translucent band with a light hairline.
    func glassCard(_ tone: Color, radius: CGFloat, rim: CGFloat = 4) -> some View {
        background {
            ZStack {
                let outer = RoundedRectangle(cornerRadius: radius, style: .continuous)
                Group {
                    if #available(macOS 26, *), !GlassDebug.fallback {
                        Color.clear.glassEffect(Glass.regular.tint(tone.opacity(0.35)), in: outer)
                    } else {
                        outer.fill(tone.opacity(0.55))
                            .overlay(outer.strokeBorder(Color.white.opacity(0.45), lineWidth: 0.75))
                    }
                }
                .shadow(color: Brand.shadow.opacity(0.10), radius: 1.5, y: 1)
                .shadow(color: Brand.shadow.opacity(0.12), radius: 16, y: 8)
                RoundedRectangle(cornerRadius: max(radius - rim, 2), style: .continuous)
                    .fill(tone)
                    .padding(rim)
            }
            // Decoration only: the rim never catches clicks meant for a neighbor.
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

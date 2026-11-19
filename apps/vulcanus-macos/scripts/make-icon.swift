// Produces the artwork of the Icon Composer document `Vulcanus/AppIcon.icon` from the statue
// photograph: a square crop, full-bleed at 1024×1024. The current icon is the dark studio photo
// framed on Vulcan's head: `statue-dark.png 836 30 700`.
// The system applies the icon shape, edge highlights and shadow; `icon.json` sets the layer.
// Usage: swift scripts/make-icon.swift <photo> Vulcanus/AppIcon.icon/Assets/statue.png [x y side]
// Check the result with Icon Composer, or render it:
//   "/Applications/Xcode.app/Contents/Applications/Icon Composer.app/Contents/Executables/ictool" \
//     Vulcanus/AppIcon.icon --export-image --output-file icon.png --platform macOS --rendition Default \
//     --width 512 --height 512 --scale 1
import AppKit
let source = NSImage(contentsOf: URL(filePath: CommandLine.arguments[1]))!.cgImage(forProposedRect: nil, context: nil, hints: nil)!
// Optional crop: x y side, in pixels from the top-left (default: the rightmost full-height square).
let args = CommandLine.arguments.dropFirst(3).compactMap { Int($0) }
let side = args.count == 3 ? args[2] : min(source.width, source.height)
let origin = args.count == 3 ? CGPoint(x: args[0], y: args[1]) : CGPoint(x: source.width - side, y: 0)
let crop = source.cropping(to: CGRect(origin: origin, size: CGSize(width: side, height: side)))!
let context = CGContext(data: nil, width: 1024, height: 1024, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
context.interpolationQuality = .high
context.draw(crop, in: CGRect(x: 0, y: 0, width: 1024, height: 1024))
try! NSBitmapImageRep(cgImage: context.makeImage()!).representation(using: .png, properties: [:])!.write(to: URL(filePath: CommandLine.arguments[2]))

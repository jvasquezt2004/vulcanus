// Produces the artwork of the Icon Composer document `Vulcanus/AppIcon.icon` from the statue:
// the rightmost square of the artwork (the same crop as the Tauri icon), full-bleed at 1024×1024.
// The system applies the icon shape, edge highlights and shadow; `icon.json` sets the layer.
// Usage: swift scripts/make-icon.swift <vulcanus-statue.webp> Vulcanus/AppIcon.icon/Assets/statue.png
// Check the result with Icon Composer, or render it:
//   "/Applications/Xcode.app/Contents/Applications/Icon Composer.app/Contents/Executables/ictool" \
//     Vulcanus/AppIcon.icon --export-image --output-file icon.png --platform macOS --rendition Default \
//     --width 512 --height 512 --scale 1
import AppKit
let source = NSImage(contentsOf: URL(filePath: CommandLine.arguments[1]))!.cgImage(forProposedRect: nil, context: nil, hints: nil)!
let side = min(source.width, source.height)
let crop = source.cropping(to: CGRect(x: source.width - side, y: 0, width: side, height: side))!
let context = CGContext(data: nil, width: 1024, height: 1024, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
context.interpolationQuality = .high
context.draw(crop, in: CGRect(x: 0, y: 0, width: 1024, height: 1024))
try! NSBitmapImageRep(cgImage: context.makeImage()!).representation(using: .png, properties: [:])!.write(to: URL(filePath: CommandLine.arguments[2]))

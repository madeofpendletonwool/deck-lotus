# The libraries bring their own rules; these are for what isn't covered.

# OpenCV's native code looks this up by name to report an error
-keep class org.opencv.core.CvException { *; }

# Readable crash reports: real file names and line numbers. The names themselves are open source.
-dontobfuscate
-keepattributes SourceFile,LineNumberTable

# ML Kit creates these by name; without their constructors, reading a card's text fails
-keep class * implements com.google.firebase.components.ComponentRegistrar { <init>(); }

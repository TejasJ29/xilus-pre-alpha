# App interruptions and device permissions
Use when an app feature can be interrupted by the system, or needs the camera, location, notifications, files or another protected device feature.

- Assume the app can be sent to the background or closed at any moment. Save drafts and progress as they change, not only when a screen is left.
- On return, check that what is on screen is still true: sign-in, permissions, timers and data may have changed.
- Rotating the device or changing system settings must not lose what was typed or restart an action.
- Make the back gesture or button do what the user expects, and ask before discarding unsaved work.
- Ask for a permission when the user starts the feature that needs it, after making clear why, not at first launch.
- Handle every answer: allowed, denied, denied for good, limited access and not available on this device. The rest of the app must keep working.
- After a permanent denial, explain how to change it in the system settings instead of asking again and again.
- Release the camera, location updates, audio and listeners when they are no longer needed.
- Treat data arriving from a link or notification that opens the app as untrusted, and check it before acting on it.

Permission declarations usually live in an app settings file. If it is not in your allowed files, say in your summary what needs adding. List the interruption cases the user should try on a real device.

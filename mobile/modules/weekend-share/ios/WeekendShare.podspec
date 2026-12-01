Pod::Spec.new do |s|
  s.name           = 'WeekendShare'
  s.version        = '1.0.0'
  s.summary        = 'Shares several files at once (the scenario cards as a photo stack).'
  s.description    = 'Shares several files at once (the scenario cards as a photo stack).'
  s.author         = 'The Weekend'
  s.homepage       = 'https://weekend-league-web.vercel.app'
  s.license        = 'UNLICENSED'
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.source_files = "**/*.{h,m,swift}"
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }
end

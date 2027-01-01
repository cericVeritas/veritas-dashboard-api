[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$FrontendPath,
    [Parameter(Mandatory)][string]$OutputDirectory
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$staging = $PSScriptRoot
$api = Split-Path -Parent $staging
$frontend = (Resolve-Path -LiteralPath $FrontendPath).Path
$website = Join-Path $frontend 'build'
$output = [IO.Path]::GetFullPath($OutputDirectory)
$ca = Join-Path $staging 'documentdb-ca/global-bundle.pem'
$caHash = '90a6f1a7978a1b1b096dca6c57511ca48d3b8cf052f8e704baf358f34ea2f21b'
$zipTime = [DateTimeOffset]::Parse('2000-01-01T00:00:00Z')

function Get-SourceRevision([string]$Repository) {
    $revision = git -C $Repository rev-parse HEAD
    if ($LASTEXITCODE -ne 0 -or $revision -notmatch '^[0-9a-f]{40}$') {
        throw "Cannot identify the source revision in $Repository"
    }
    git -C $Repository diff --quiet HEAD --
    if ($LASTEXITCODE -ne 0) { throw "Use a clean checkout in $Repository" }
    return $revision
}

function Add-Tree($Entries, [string]$Directory, [string]$Prefix, [string[]]$Exclude = @()) {
    foreach ($file in Get-ChildItem -LiteralPath $Directory -File -Force -Recurse) {
        $relative = [IO.Path]::GetRelativePath($Directory, $file.FullName).Replace('\', '/')
        if ($Exclude | Where-Object { $relative -eq $_ -or $relative.StartsWith($_ + '/', [StringComparison]::Ordinal) }) {
            continue
        }
        $Entries.Add($Prefix + $relative, $file.FullName)
    }
}

function Write-Archive([string]$Name, [string[]]$Modules, [string[]]$Services, [switch]$Site, [switch]$PrivateTls) {
    $entries = [Collections.Generic.SortedDictionary[string,string]]::new([StringComparer]::Ordinal)
    $entries.Add('package.json', (Join-Path $staging 'package.json'))
    $entries.Add('package-lock.json', (Join-Path $staging 'package-lock.json'))
    Add-Tree $entries (Join-Path $staging 'node_modules') 'node_modules/' @('.bin')
    foreach ($module in $Modules) {
        $entries.Add("staging/$module.cjs", (Join-Path $staging "$module.cjs"))
    }
    foreach ($service in $Services) {
        $entries.Add("services/$service.cjs", (Join-Path $api "services/$service.cjs"))
    }
    if ($PrivateTls) { $entries.Add('global-bundle.pem', $ca) }
    if ($Site) {
        Add-Tree $entries $website 'staging/site/' @('revision.txt')
        $entries.Add('staging/site/revision.txt', '')
    }
    $archivePath = Join-Path $output "$Name.zip"
    $destination = [IO.File]::Open($archivePath, [IO.FileMode]::CreateNew)
    try {
        $zip = [IO.Compression.ZipArchive]::new($destination, [IO.Compression.ZipArchiveMode]::Create, $true)
        try {
            foreach ($pair in $entries.GetEnumerator()) {
                $entry = $zip.CreateEntry($pair.Key, [IO.Compression.CompressionLevel]::Optimal)
                $entry.LastWriteTime = $zipTime
                $entry.ExternalAttributes = 0
                $stream = $entry.Open()
                try {
                    if ($pair.Key -eq 'staging/site/revision.txt') {
                        $stream.Write([Text.Encoding]::UTF8.GetBytes("$frontendRevision`n"))
                    } else {
                        $source = [IO.File]::OpenRead($pair.Value)
                        try { $source.CopyTo($stream) } finally { $source.Dispose() }
                    }
                } finally { $stream.Dispose() }
            }
        } finally { $zip.Dispose() }
    } finally { $destination.Dispose() }
    [ordered]@{ file = "$Name.zip"; sha256 = (Get-FileHash -LiteralPath $archivePath).Hash.ToLowerInvariant() }
}

$apiRevision = Get-SourceRevision $api
$frontendRevision = Get-SourceRevision $frontend
if ((Get-FileHash -LiteralPath $ca).Hash.ToLowerInvariant() -ne $caHash) { throw 'DocumentDB CA digest mismatch' }
if (!(Test-Path -LiteralPath (Join-Path $website 'index.html') -PathType Leaf)) { throw 'Build the same-origin frontend first' }
$manifest = Get-Content -LiteralPath (Join-Path $staging 'package.json') -Raw | ConvertFrom-Json -AsHashtable
foreach ($dependency in $manifest.dependencies.GetEnumerator()) {
    $installed = Get-Content -LiteralPath (Join-Path $staging "node_modules/$($dependency.Key)/package.json") -Raw | ConvertFrom-Json
    if ($installed.version -ne $dependency.Value) { throw "Unexpected installed version of $($dependency.Key). Run npm ci." }
}
if (Test-Path -LiteralPath $output) { throw "Choose a new output directory: $output" }
New-Item -ItemType Directory -Path $output | Out-Null

$packages = @(
    Write-Archive 'fiducia360-portal' @(
        'accountWorkspace', 'analystInvitationEmail', 'analyticsHandler', 'claimAnalytics', 'claimsIntake',
        'claimsStorage', 'contractHistory', 'contractRegistry', 'dynamoContracts', 'expressSessions',
        'groupResources', 'handler', 'legacyFlatFileUpload', 'membership', 'mongoAccountMembership',
        'mongoMembership', 'openSearch', 'pilotAccountProvisioner', 'pilotMembershipWrites', 'pilotMongoMembership',
        'preRelease', 'previewSite', 'priceLookup', 'priceMap', 'productionAccountMembership',
        'publicSignupApi', 'releaseWeb', 'scopedContracts', 'stagingMongoMembership'
    ) @('claimsSubmissions', 'featureRoles', 'invitationMailSecret', 'verifyPassword') -Site
    Write-Archive 'fiducia360-membership-resolver' @(
        'expressSessions', 'membership', 'mongoAccountMembership', 'mongoMembership',
        'productionAccountMembership', 'stagingMongoMembership'
    ) @('featureRoles', 'verifyPassword') -PrivateTls
    Write-Archive 'fiducia360-signup-writer' @(
        'productionPilotDocumentDb', 'publicSignup', 'productionAccountMembership', 'membership',
        'mongoAccountMembership', 'mongoMembership', 'stagingMongoMembership', 'expressSessions',
        'pilotAccountProvisioner', 'pilotMembershipWrites', 'pilotMongoMembership'
    ) @('featureRoles', 'verifyPassword') -PrivateTls
)
[ordered]@{
    frontendCommit = $frontendRevision
    apiCommit = $apiRevision
    documentDbCaSha256 = $caHash
    packages = $packages
} | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $output 'manifest.json') -Encoding utf8

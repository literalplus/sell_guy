{
  description = "Sell Guy development environment";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    pnpm = {
      url = "github:pnpm/pnpm/v12.30.1";
      flake = false;
    };
  };

  outputs = { nixpkgs, pnpm, ... }:
    let
      systems = [
        "x86_64-linux"
        "aarch64-linux"
        "aarch64-darwin"
      ];
      forAllSystems = f: builtins.listToAttrs (map
        (system: {
          name = system;
          value = f system;
        })
        systems);
      lock = builtins.fromJSON (builtins.readFile ./flake.lock);
      pnpmVersion = nixpkgs.lib.removePrefix "v" lock.nodes.pnpm.original.ref;
      packageManagerVersion = nixpkgs.lib.removePrefix "pnpm@" (
        (builtins.fromJSON (builtins.readFile ./package.json)).packageManager
      );
    in
    assert packageManagerVersion == pnpmVersion;
    {
      devShells = forAllSystems (system:
        let
          pkgs = import nixpkgs { inherit system; };
          containerTools = if pkgs.stdenv.hostPlatform.isLinux then "Podman, Podman Compose, " else "";
          pnpmPackage = pkgs.rustPlatform.buildRustPackage {
            pname = "pnpm";
            version = pnpmVersion;
            src = pnpm;

            cargoLock = {
              lockFile = "${pnpm}/Cargo.lock";
              allowBuiltinFetchGit = true;
            };

            nativeBuildInputs = with pkgs; [
              installShellFiles
              makeWrapper
              pkg-config
            ];
            buildInputs = with pkgs; [
              aws-lc
              sqlite
              zstd
            ];

            postPatch = ''
              sed -i '/# >>> pnpm-managed cargo sources >>>/,/# <<< pnpm-managed cargo sources <<</d' .cargo/config.toml
            '';

            cargoBuildFlags = [ "--bin=pnpm" ];
            doCheck = false;

            postInstall = ''
              makeWrapper "$out/bin/pnpm" "$out/bin/pnpx" --add-flag dlx
              ln -s pnpm "$out/bin/pn"
              ln -s pnpx "$out/bin/pnx"
            '';

            meta = {
              description = "Fast, disk space efficient package manager for JavaScript";
              homepage = "https://pnpm.io/";
              mainProgram = "pnpm";
            };
          };
        in
        {
          default = pkgs.mkShell {
            packages = with pkgs; [
              nodejs_26
              pnpmPackage
              rustc
              cargo
              rustfmt
              clippy
              gcc
              gnumake
              perl
              pkg-config
              postgresql_16
              kubectl
              kubernetes-helm
            ] ++ pkgs.lib.optionals pkgs.stdenv.hostPlatform.isLinux [
              pkgs.podman
              pkgs.podman-compose
            ];

            shellHook = ''
              export npm_config_manage_package_manager_versions="false"
              export DATABASE_URL="''${DATABASE_URL:-postgres://sell_guy:change-me@localhost:5432/sell_guy}"
              export API_HOST="''${API_HOST:-0.0.0.0}"
              export API_PORT="''${API_PORT:-8080}"
              echo "Sell Guy toolchain ready (${containerTools}Node, pnpm ${pnpmVersion}, Rust, PostgreSQL, kubectl, Helm)."
              echo "Use: pnpm install && pnpm dev"
            '';
          };
        });
    };
}

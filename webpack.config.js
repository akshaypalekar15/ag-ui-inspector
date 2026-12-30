const path = require("path");
const HtmlWebpackPlugin = require("html-webpack-plugin");
const CopyWebpackPlugin = require("copy-webpack-plugin");

module.exports = (_env, argv) => ({
  mode: argv.mode === "production" ? "production" : "development",
  devtool: argv.mode === "production" ? false : "cheap-module-source-map",
  entry: {
    background: "./src/background/sw.ts",
    devtools: "./src/devtools/devtools.ts",
    panel: "./src/panel/panel.tsx"
  },
  output: {
    path: path.resolve(__dirname, "dist"),
    filename: "[name].js",
    clean: true
  },
  resolve: {
    extensions: [".ts", ".tsx", ".js"]
  },
  module: {
    rules: [
      {
        test: /\.tsx?$/,
        exclude: /node_modules/,
        use: {
          loader: "ts-loader",
          options: {
            transpileOnly: argv.mode === "development"
          }
        }
      },
      {
        test: /\.css$/,
        use: ["style-loader", "css-loader"]
      }
    ]
  },
  plugins: [
    new HtmlWebpackPlugin({
      template: "./src/devtools/devtools.html",
      filename: "devtools.html",
      chunks: ["devtools"],
      inject: "body"
    }),
    new HtmlWebpackPlugin({
      template: "./src/panel/panel.html",
      filename: "panel.html",
      chunks: ["panel"],
      inject: "body"
    }),
    new CopyWebpackPlugin({
      patterns: [
        { from: "./src/lib/ag-ui-replay.mjs", to: "ag-ui-replay.mjs", info: { minimized: true } },
        { from: "./src/assets/manifest.json", to: "manifest.json" },
        { from: "./icons", to: "icons" }
      ]
    })
  ]
});

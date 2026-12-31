pluginManagement {
    repositories { google(); mavenCentral(); gradlePluginPortal() }
}
val source = file(providers.gradleProperty("glassRoot").get())
dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories { google(); mavenCentral() }
    versionCatalogs {
        create("libs") { from(files(source.resolve("gradle/libs.versions.toml"))) }
    }
}
rootProject.name = "OfficeGlass"
include(":glassinput")
project(":glassinput").projectDir = source.resolve("glassinput")
